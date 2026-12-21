import { describe, expect, it } from 'vitest';
import {
  DocReader,
  DocStore,
  KeyInternTable,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  type NodeId,
} from '@typetree/core';
import type {
  FrameCamera,
  LayoutNodeBox,
  NodeDescriber,
  SceneTextRun,
} from '../src/contracts.js';
import { LayoutArena, type LayoutOptions } from '../src/layout/arena.js';
import { TextMeasurer } from '../src/layout/measure.js';
import {
  FlatDomPool,
  MAX_ACTIVE_DOM,
} from '../src/render/dom-pool.js';
import { createThemePalette } from '../src/theme/palette.js';

const textEncoder = new TextEncoder();
const darkPalette = createThemePalette('dark');
const REPLACEMENT_CHAR = '\uFFFD';

interface MockDocument {
  createElement(tagName: string): MockElement;
}

class MockElement {
  readonly tagName: string;
  readonly ownerDocument: MockDocument | null;
  className = '';
  readonly style: Record<string, unknown> & {
    setProperty(name: string, value: string): void;
  };
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  textContent = '';

  constructor(tagName: string, ownerDocument: MockDocument | null) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    const style: Record<string, unknown> & {
      setProperty(name: string, value: string): void;
    } = {
      setProperty: (name: string, value: string): void => {
        style[name] = value;
      },
    };
    this.style = style;
  }

  appendChild<T extends MockElement>(child: T): T {
    if (child.parentNode !== null) {
      const index = child.parentNode.children.indexOf(child);
      if (index >= 0) child.parentNode.children.splice(index, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const index = this.children.indexOf(child);
    if (index < 0) throw new Error('Child not found');
    this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  replaceChildren(...nodes: MockElement[]): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }

  getRootNode(): unknown {
    return this.ownerDocument;
  }

  setAttribute(name: string, value: string): void {
    this.style[`attr:${name}`] = value;
  }

  removeAttribute(name: string): void {
    delete this.style[`attr:${name}`];
  }
}

function asElement(el: MockElement): HTMLElement {
  return el as unknown as HTMLElement;
}

interface EntryIds {
  readonly containerId: NodeId;
  readonly labelId: NodeId;
  readonly latencyId: NodeId;
  readonly statusId: NodeId;
}

interface CjkDocFixture {
  readonly store: DocStore;
  readonly rootId: NodeId;
  readonly entries: readonly EntryIds[];
  readonly targetLatencyId: NodeId;
  readonly describer: NodeDescriber;
}

function buildCjkDoc(entryCount = 2500): CjkDocFixture {
  const builder = new TapeBuilder();
  const keys = new KeyInternTable();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const appendSource = (text: string): { start: number; end: number } => {
    const bytes = textEncoder.encode(text);
    const start = byteLength;
    chunks.push(bytes);
    byteLength += bytes.length;
    return { start, end: byteLength };
  };
  const addStringLeaf = (text: string): NodeId => {
    const span = appendSource(text);
    return builder.addScalar(ScalarSubKind.String, span.start, span.end);
  };

  const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
  const containerIds = new Set<NodeId>([rootId]);
  const entryIds: NodeId[] = [];
  const entries: EntryIds[] = [];

  for (let i = 0; i < entryCount; i++) {
    const containerId = builder.addContainer(NodeKind.Sequence, 0, 0);
    containerIds.add(containerId);
    const labelId = addStringLeaf(`服务集群 #${i}`);
    const latencyId = addStringLeaf(
      `延迟毫秒: ${String(i).padStart(4, '0')}`,
    );
    const statusId = addStringLeaf(`状态 🚀 ${i}`);
    builder.setChildren(containerId, [labelId, latencyId, statusId]);
    entryIds.push(containerId);
    entries.push({ containerId, labelId, latencyId, statusId });
  }
  builder.setChildren(rootId, entryIds);

  const sourceBytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    sourceBytes.set(chunk, offset);
    offset += chunk.length;
  }
  const finished = builder.finish(rootId);
  const store = DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );

  const describer: NodeDescriber = (reader: DocReader, nodeId: NodeId) => {
    if (containerIds.has(nodeId)) {
      return {
        nodeId,
        surface: 'none',
        decor: 'none',
        hue: 'neutral',
        container: 'stack',
      };
    }
    return {
      nodeId,
      surface: 'inline',
      decor: 'none',
      hue: 'neutral',
      mono: true,
      text: reader.rawText(nodeId),
    };
  };

  const first = entries[0];
  if (first === undefined) throw new Error('Missing first entry');
  return {
    store,
    rootId,
    entries,
    targetLatencyId: first.latencyId,
    describer,
  };
}

function parseJsonStore(jsonText: string): DocStore {
  const sourceBytes = textEncoder.encode(jsonText);
  const keys = new KeyInternTable();
  const builder = new TapeBuilder(64);
  const byteAt = (charIndex: number): number =>
    textEncoder.encode(jsonText.slice(0, charIndex)).byteLength;
  let pos = 0;
  const skipWs = (): void => {
    while (pos < jsonText.length && /\s/.test(jsonText[pos]!)) pos += 1;
  };
  const parseStringToken = (): string => {
    const start = pos;
    pos += 1;
    while (pos < jsonText.length) {
      const ch = jsonText[pos];
      if (ch === '\\') {
        pos += 2;
        continue;
      }
      if (ch === '"') {
        pos += 1;
        break;
      }
      pos += 1;
    }
    const decoded: unknown = JSON.parse(jsonText.slice(start, pos));
    return typeof decoded === 'string' ? decoded : '';
  };
  const parseValue = (): NodeId => {
    skipWs();
    const start = pos;
    const ch = jsonText[pos];
    if (ch === '{') {
      pos += 1;
      const id = builder.addContainer(
        NodeKind.Mapping,
        byteAt(start),
        byteAt(pos),
      );
      skipWs();
      if (jsonText[pos] === '}') {
        pos += 1;
        builder.setSpan(id, byteAt(start), byteAt(pos));
        return id;
      }
      while (pos < jsonText.length) {
        skipWs();
        const keyStart = pos;
        const key = parseStringToken();
        const keyId = builder.addKey(
          keys.intern(key),
          byteAt(keyStart),
          byteAt(pos),
        );
        builder.appendChild(id, keyId);
        skipWs();
        if (jsonText[pos] === ':') pos += 1;
        builder.appendChild(id, parseValue());
        skipWs();
        if (jsonText[pos] === ',') {
          pos += 1;
          continue;
        }
        if (jsonText[pos] === '}') {
          pos += 1;
          break;
        }
        break;
      }
      builder.setSpan(id, byteAt(start), byteAt(pos));
      return id;
    }
    if (ch === '[') {
      pos += 1;
      const id = builder.addContainer(
        NodeKind.Sequence,
        byteAt(start),
        byteAt(pos),
      );
      skipWs();
      if (jsonText[pos] === ']') {
        pos += 1;
        builder.setSpan(id, byteAt(start), byteAt(pos));
        return id;
      }
      while (pos < jsonText.length) {
        builder.appendChild(id, parseValue());
        skipWs();
        if (jsonText[pos] === ',') {
          pos += 1;
          continue;
        }
        if (jsonText[pos] === ']') {
          pos += 1;
          break;
        }
        break;
      }
      builder.setSpan(id, byteAt(start), byteAt(pos));
      return id;
    }
    if (ch === '"') {
      parseStringToken();
      return builder.addScalar(
        ScalarSubKind.String,
        byteAt(start),
        byteAt(pos),
      );
    }
    if (jsonText.startsWith('true', pos)) {
      pos += 4;
      return builder.addScalar(
        ScalarSubKind.BoolTrue,
        byteAt(start),
        byteAt(pos),
      );
    }
    if (jsonText.startsWith('false', pos)) {
      pos += 5;
      return builder.addScalar(
        ScalarSubKind.BoolFalse,
        byteAt(start),
        byteAt(pos),
      );
    }
    if (jsonText.startsWith('null', pos)) {
      pos += 4;
      return builder.addScalar(
        ScalarSubKind.Null,
        byteAt(start),
        byteAt(pos),
      );
    }
    while (pos < jsonText.length && /[-+0-9.eE]/.test(jsonText[pos]!)) {
      pos += 1;
    }
    return builder.addScalar(
      ScalarSubKind.Number,
      byteAt(start),
      byteAt(pos),
    );
  };
  const rootId = parseValue();
  const finished = builder.finish(rootId);
  return DocStore.fromTape(
    finished.tape,
    finished.rootId,
    sourceBytes,
    keys,
  );
}

function makeMeasurer(): TextMeasurer {
  return new TextMeasurer({
    fontSize: 12,
    lineHeight: 18,
    charWidth: 8,
    sansCharWidth: 8,
  });
}

function rectanglesOverlap(a: LayoutNodeBox['rect'], b: LayoutNodeBox['rect']): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

describe('CJK / UTF-8 large-document performance gate', () => {
  it('lays out a 2,500-entry CJK/emoji document within 1500ms with valid boxes and no UTF-8 corruption', () => {
    const fixture = buildCjkDoc(2500);
    const measurer = makeMeasurer();
    const options: LayoutOptions = {
      measurer,
      padding: 0,
      layoutCacheKey: 'cjk-perf-gate-v1',
    };
    const arena = new LayoutArena(measurer);

    const startedAt = performance.now();
    arena.compute(fixture.store.reader, fixture.describer, options);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1500);
    expect(arena.lastComputeWasIncremental).toBe(false);

    const boxes = arena.allBoxes();
    // root + 2,500 entry containers + 7,500 leaves = 10,001 nodes.
    expect(boxes.length).toBe(10001);

    const boxesByParent = new Map<NodeId, LayoutNodeBox[]>();
    for (const box of boxes) {
      const { rect } = box;
      for (const value of [rect.x, rect.y, rect.width, rect.height]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(Number.isInteger(value)).toBe(true);
      }
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.height).toBeGreaterThan(0);

      const extras = arena.getExtras(box.nodeId);
      if (box.descriptor.container === undefined) {
        const text = extras?.text ?? box.descriptor.text ?? '';
        expect(text.length).toBeGreaterThan(0);
        expect(text.includes(REPLACEMENT_CHAR)).toBe(false);
        expect(fixture.store.reader.rawText(box.nodeId).includes(REPLACEMENT_CHAR)).toBe(
          false,
        );
      }

      const siblings = boxesByParent.get(box.parentId);
      if (siblings === undefined) {
        boxesByParent.set(box.parentId, [box]);
      } else {
        siblings.push(box);
      }
    }

    // Verify text content survived UTF-8 decoding intact.
    const allTexts = boxes
      .map((box) => arena.getExtras(box.nodeId)?.text ?? '')
      .filter((text) => text.length > 0);
    expect(allTexts.some((text) => text.includes('服务集群'))).toBe(true);
    expect(allTexts.some((text) => text.includes('延迟毫秒'))).toBe(true);
    expect(allTexts.some((text) => text.includes('状态 🚀'))).toBe(true);

    // Sibling boxes in each stack container must not overlap.
    for (const siblings of boxesByParent.values()) {
      if (siblings.length < 2) continue;
      const sorted = [...siblings].sort(
        (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x,
      );
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const cur = sorted[i];
        if (prev === undefined || cur === undefined) continue;
        expect(rectanglesOverlap(prev.rect, cur.rect)).toBe(false);
      }
    }
  });

  it('takes the O(k) incremental fast-path on a same-width scalar edit and matches a fresh full layout exactly', () => {
    const fixture = buildCjkDoc(2500);
    const measurer = makeMeasurer();
    const options: LayoutOptions = {
      measurer,
      padding: 0,
      layoutCacheKey: 'cjk-perf-gate-v1',
    };
    const arena = new LayoutArena(measurer);
    arena.compute(fixture.store.reader, fixture.describer, options);
    expect(arena.lastComputeWasIncremental).toBe(false);

    fixture.store.dispatch({
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.targetLatencyId,
          value: '延迟毫秒: 0002',
        },
      ],
      label: 'edit-latency',
    });

    const startedAt = performance.now();
    arena.compute(fixture.store.reader, fixture.describer, options);
    const elapsedMs = performance.now() - startedAt;

    expect(arena.lastComputeWasIncremental).toBe(true);
    expect(elapsedMs).toBeLessThan(20);

    const editedBox = arena.getBox(fixture.targetLatencyId);
    expect(editedBox?.descriptor.text).toBe('延迟毫秒: 0002');
    expect(arena.getExtras(fixture.targetLatencyId)?.text).toBe(
      '延迟毫秒: 0002',
    );

    const fresh = new LayoutArena(measurer);
    fresh.compute(fixture.store.reader, fixture.describer, options);
    expect(fresh.lastComputeWasIncremental).toBe(false);

    const incrementalBoxes = arena.allBoxes();
    const fullBoxes = fresh.allBoxes();
    expect(incrementalBoxes.length).toBe(fullBoxes.length);
    for (let i = 0; i < incrementalBoxes.length; i++) {
      const a = incrementalBoxes[i];
      const b = fullBoxes[i];
      if (a === undefined || b === undefined) {
        throw new Error(`Missing box at index ${i}`);
      }
      expect(a.nodeId).toBe(b.nodeId);
      expect(a.rect).toEqual(b.rect);
      expect(a.descriptor.text).toBe(b.descriptor.text);
      expect(arena.getExtras(a.nodeId)?.text).toBe(
        fresh.getExtras(b.nodeId)?.text,
      );
    }
  });

  it('does not reuse incremental layout cache across a replaced DocStore/tape', () => {
    const storeA = parseJsonStore('{}');
    const storeB = parseJsonStore('{"a":1,"b":2}');
    expect(storeB.reader.rootId).toBe(storeA.reader.rootId);
    expect(storeA.reader.rev).toBe(0);
    expect(storeB.reader.rev).toBe(0);

    const measurer = makeMeasurer();
    const arena = new LayoutArena(measurer);
    const describer: NodeDescriber = (reader, nodeId) => {
      if (reader.kind(nodeId) !== NodeKind.Scalar) {
        return {
          nodeId,
          surface: 'none',
          decor: 'none',
          hue: 'neutral',
          container: 'stack',
        };
      }
      return {
        nodeId,
        surface: 'inline',
        decor: 'none',
        hue: 'neutral',
        mono: true,
        text: reader.rawText(nodeId),
      };
    };

    arena.compute(storeA.reader, describer, {
      store: storeA,
      measurer,
      padding: 0,
      layoutCacheKey: 'same',
    });
    expect(arena.lastComputeWasIncremental).toBe(false);
    const boxesA = arena.allBoxes().length;

    arena.compute(storeB.reader, describer, {
      store: storeB,
      measurer,
      padding: 0,
      layoutCacheKey: 'same',
    });
    expect(arena.lastComputeWasIncremental).toBe(false);
    expect(arena.allBoxes().length).toBeGreaterThan(boxesA);
    for (const childId of storeB.reader.childrenOf(storeB.reader.rootId)) {
      expect(arena.getBox(childId)).toBeDefined();
    }
  });

  it('falls back to full layout when a structural edit marks structureDirty', () => {
    const fixture = buildCjkDoc(2500);
    const measurer = makeMeasurer();
    const options: LayoutOptions = {
      measurer,
      padding: 0,
      layoutCacheKey: 'cjk-perf-gate-v1',
    };
    const arena = new LayoutArena(measurer);
    arena.compute(fixture.store.reader, fixture.describer, options);
    expect(arena.lastComputeWasIncremental).toBe(false);

    const first = fixture.entries[0];
    if (first === undefined) throw new Error('Missing first entry');
    const newId = fixture.store.allocId();
    fixture.store.dispatch({
      steps: [
        {
          type: 'SpliceChildren',
          parentId: first.containerId,
          index: 1,
          deleteCount: 0,
          insert: [
            {
              id: newId,
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.String,
              flags: 0,
              typeExt: 0,
              raw: '状态 🚀 新增',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
          ],
        },
      ],
      label: 'insert-prop',
    });
    expect(
      fixture.store.reader.overlay.structureDirty.words.some(
        (word) => word !== 0,
      ),
    ).toBe(true);

    arena.compute(fixture.store.reader, fixture.describer, options);
    expect(arena.lastComputeWasIncremental).toBe(false);
    expect(arena.getBox(newId)?.descriptor.text).toBe('状态 🚀 新增');
  });

  it('scales the FlatDomPool cap for 4K viewports while preserving the 600 cap at 720p', () => {
    const runs: SceneTextRun[] = Array.from({ length: 900 }, (_, index) => {
      const col = index % 45;
      const row = Math.floor(index / 45);
      return {
        nodeId: index + 1,
        rect: { x: 8 + col * 28, y: 8 + row * 32, width: 24, height: 20 },
        text: `服务 🚀 ${index}`,
        hue: 'blue',
        mono: true,
        align: 'left',
        multiline: false,
      };
    });

    const camera4k: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 3840,
      viewportHeight: 2160,
    };
    const doc4k: MockDocument = {
      createElement(tagName: string): MockElement {
        return new MockElement(tagName, doc4k);
      },
    };
    const container4k = doc4k.createElement('div');
    const pool4k = new FlatDomPool(asElement(container4k));
    const result4k = pool4k.sync(
      camera4k,
      { textRuns: runs, widgetSlots: [] },
      darkPalette,
    );
    expect(MAX_ACTIVE_DOM).toBe(600);
    expect(result4k.activeTextCount).toBe(900);
    expect(result4k.overflowTextRuns).toHaveLength(0);
    expect(pool4k.getActiveCount()).toBe(900);

    const camera720p: FrameCamera = {
      x: 0,
      y: 0,
      zoom: 1,
      viewportWidth: 1280,
      viewportHeight: 720,
    };
    const doc720p: MockDocument = {
      createElement(tagName: string): MockElement {
        return new MockElement(tagName, doc720p);
      },
    };
    const container720p = doc720p.createElement('div');
    const pool720p = new FlatDomPool(asElement(container720p));
    const result720p = pool720p.sync(
      camera720p,
      { textRuns: runs, widgetSlots: [] },
      darkPalette,
    );
    expect(result720p.activeTextCount).toBe(MAX_ACTIVE_DOM);
    expect(result720p.activeTextCount).toBe(600);
    expect(result720p.overflowTextRuns).toHaveLength(300);
    expect(pool720p.getActiveCount()).toBe(600);
  });
});
