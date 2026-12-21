import { describe, expect, it } from 'vitest';
import { DISPOSE_SYMBOL } from '@typetree/kernel';
import {
  DocReader,
  DocStore,
  FLAG_HAS_DUP_KEY,
  FLAG_IS_KEY,
  KeyInternTable,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  TapeBuilder,
  getTapeNodeCount,
  selectionEquals,
  type NodeId,
  type SemanticSelection,
  type SerializedSubtree,
} from '@typetree/core';
import {
  WorkerEngine,
  compactDocument,
  defaultPrintDirtySubtree,
  handleWorkerRequest,
  hydrateDocReader,
  patchDocumentBytes,
  serializeDocSnapshot,
  type DirtySubtreePrinter,
  type SerializedDocSnapshot,
  type WorkerLike,
  type WorkerMessageEvent,
  type WorkerMessageListener,
  type WorkerRequest,
} from '@typetree/worker-engine';

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder();

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  expect(sharedDecoder.decode(actual)).toBe(sharedDecoder.decode(expected));
}

function captureStructuredClone(): (
  value: unknown,
  options?: { transfer?: Transferable[] },
) => unknown {
  const fn = (
    globalThis as {
      structuredClone?: (
        value: unknown,
        options?: { transfer?: Transferable[] },
      ) => unknown;
    }
  ).structuredClone;
  if (typeof fn !== 'function') {
    throw new Error('structuredClone is required for this test');
  }
  return fn;
}

interface JsoncFixture {
  readonly source: string;
  readonly sourceBytes: Uint8Array;
  readonly keys: KeyInternTable;
  readonly tape: Uint32Array;
  readonly rootId: NodeId;
  readonly nodeCount: number;
  readonly nestedSpan: { readonly start: number; readonly end: number };
  readonly flagsSpan: { readonly start: number; readonly end: number };
  readonly nodes: {
    readonly rootId: NodeId;
    readonly titleKey: NodeId;
    readonly titleValue: NodeId;
    readonly versionKey: NodeId;
    readonly versionValue: NodeId;
    readonly nestedKey: NodeId;
    readonly nestedMapping: NodeId;
    readonly innerKey: NodeId;
    readonly innerValue: NodeId;
    readonly dup1Key: NodeId;
    readonly dup1Value: NodeId;
    readonly dup2Key: NodeId;
    readonly dup2Value: NodeId;
    readonly sixKey: NodeId;
    readonly sixValue: NodeId;
    readonly flagsKey: NodeId;
    readonly flagsSequence: NodeId;
    readonly trueValue: NodeId;
    readonly falseValue: NodeId;
    readonly xValue: NodeId;
    readonly notesKey: NodeId;
    readonly notesValue: NodeId;
    readonly tailKey: NodeId;
    readonly tailValue: NodeId;
  };
}

function buildJsoncFixture(): JsoncFixture {
  const lines = [
    '{',
    '    // top-level comment',
    '    "title"  :  "jsonc fixture",',
    '    /* block comment',
    '       with irregular indent */',
    '      "version": 3,',
    '    "nested" : {',
    '        "inner" : "value",',
    '        // duplicate keys below',
    '        "dup": 1,',
    '        "dup"  :   2,',
    '        /* inner',
    '           block */',
    '          "six" : "six spaces"',
    '    },',
    '    "flags": [',
    '      true,',
    '      /* array comment */',
    '      false,',
    '      "x"',
    '    ],',
    '    "notes"  :  "keep   spacing",',
    '    /* final block */',
    '    "tail": "end" // trailing line comment',
    '}',
  ];
  const source = lines.join('\n');
  const sourceBytes = sharedEncoder.encode(source);
  expect(sourceBytes.byteLength).toBe(source.length);

  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const inlineSpan = (
    lineIndex: number,
    needle: string,
  ): { start: number; end: number } => {
    const line = lines[lineIndex]!;
    const index = line.indexOf(needle);
    if (index < 0) {
      throw new Error(`Token ${JSON.stringify(needle)} missing on line ${lineIndex}`);
    }
    const start = lineStarts[lineIndex]! + index;
    return { start, end: start + needle.length };
  };

  const nestedStart = lineStarts[6]! + lines[6]!.indexOf('{');
  const nestedEnd = lineStarts[14]! + lines[14]!.indexOf('}') + 1;
  const flagsStart = lineStarts[15]! + lines[15]!.indexOf('[');
  const flagsEnd = lineStarts[20]! + lines[20]!.indexOf(']') + 1;

  const keys = new KeyInternTable();
  const builder = new TapeBuilder(64);

  const appendKey = (
    parentId: NodeId,
    keyName: string,
    span: { start: number; end: number },
  ): NodeId => {
    const id = builder.addKey(keys.intern(keyName), span.start, span.end);
    builder.appendChild(parentId, id);
    return id;
  };

  const appendScalar = (
    parentId: NodeId,
    subKind: ScalarSubKind,
    span: { start: number; end: number },
  ): NodeId => {
    const id = builder.addScalar(subKind, span.start, span.end);
    builder.appendChild(parentId, id);
    return id;
  };

  const appendContainer = (
    parentId: NodeId,
    kind: typeof NodeKind.Sequence | typeof NodeKind.Mapping,
    span: { start: number; end: number },
    flags = 0,
  ): NodeId => {
    const id = builder.addContainer(kind, span.start, span.end, flags);
    builder.appendChild(parentId, id);
    return id;
  };

  const rootId = builder.addContainer(
    NodeKind.Mapping,
    0,
    sourceBytes.byteLength,
  );

  const titleKey = appendKey(rootId, 'title', inlineSpan(2, '"title"'));
  const titleValue = appendScalar(
    rootId,
    ScalarSubKind.String,
    inlineSpan(2, '"jsonc fixture"'),
  );

  const versionKey = appendKey(rootId, 'version', inlineSpan(5, '"version"'));
  const versionValue = appendScalar(
    rootId,
    ScalarSubKind.Number,
    inlineSpan(5, '3'),
  );

  const nestedKey = appendKey(rootId, 'nested', inlineSpan(6, '"nested"'));
  const nestedMapping = appendContainer(
    rootId,
    NodeKind.Mapping,
    { start: nestedStart, end: nestedEnd },
    FLAG_HAS_DUP_KEY,
  );

  const innerKey = appendKey(
    nestedMapping,
    'inner',
    inlineSpan(7, '"inner"'),
  );
  const innerValue = appendScalar(
    nestedMapping,
    ScalarSubKind.String,
    inlineSpan(7, '"value"'),
  );

  const dup1Key = appendKey(nestedMapping, 'dup', inlineSpan(9, '"dup"'));
  const dup1Value = appendScalar(
    nestedMapping,
    ScalarSubKind.Number,
    inlineSpan(9, '1'),
  );
  const dup2Key = appendKey(nestedMapping, 'dup', inlineSpan(10, '"dup"'));
  const dup2Value = appendScalar(
    nestedMapping,
    ScalarSubKind.Number,
    inlineSpan(10, '2'),
  );

  const sixKey = appendKey(nestedMapping, 'six', inlineSpan(13, '"six"'));
  const sixValue = appendScalar(
    nestedMapping,
    ScalarSubKind.String,
    inlineSpan(13, '"six spaces"'),
  );

  const flagsKey = appendKey(rootId, 'flags', inlineSpan(15, '"flags"'));
  const flagsSequence = appendContainer(rootId, NodeKind.Sequence, {
    start: flagsStart,
    end: flagsEnd,
  });
  const trueValue = appendScalar(
    flagsSequence,
    ScalarSubKind.BoolTrue,
    inlineSpan(16, 'true'),
  );
  const falseValue = appendScalar(
    flagsSequence,
    ScalarSubKind.BoolFalse,
    inlineSpan(18, 'false'),
  );
  const xValue = appendScalar(
    flagsSequence,
    ScalarSubKind.String,
    inlineSpan(19, '"x"'),
  );

  const notesKey = appendKey(rootId, 'notes', inlineSpan(21, '"notes"'));
  const notesValue = appendScalar(
    rootId,
    ScalarSubKind.String,
    inlineSpan(21, '"keep   spacing"'),
  );

  const tailKey = appendKey(rootId, 'tail', inlineSpan(23, '"tail"'));
  const tailValue = appendScalar(
    rootId,
    ScalarSubKind.String,
    inlineSpan(23, '"end"'),
  );

  const finished = builder.finish(rootId);

  return {
    source,
    sourceBytes,
    keys,
    tape: finished.tape,
    rootId,
    nodeCount: finished.nodeCount,
    nestedSpan: { start: nestedStart, end: nestedEnd },
    flagsSpan: { start: flagsStart, end: flagsEnd },
    nodes: {
      rootId,
      titleKey,
      titleValue,
      versionKey,
      versionValue,
      nestedKey,
      nestedMapping,
      innerKey,
      innerValue,
      dup1Key,
      dup1Value,
      dup2Key,
      dup2Value,
      sixKey,
      sixValue,
      flagsKey,
      flagsSequence,
      trueValue,
      falseValue,
      xValue,
      notesKey,
      notesValue,
      tailKey,
      tailValue,
    },
  };
}

describe('worker-engine compaction and patching', () => {
  it('compacts a 100,000-node document, resurrects all 5,000 deleted nodes, and redoes', () => {
    const ROW_COUNT = 10_000;
    const ITEM_COUNT = 9_999;
    const TOTAL_NODES = 100_000;
    const DELETED_ROW_COUNT = 500;
    const DELETED_ITEM_COUNT = 500;
    const DELETED_NODE_COUNT = 5_000;

    const keys = new KeyInternTable();
    const sourceParts: string[] = [];
    let sourceLength = 0;
    const expectedRaw: string[] = [];
    const expectedKeyOf: Array<string | undefined> = [];

    const allocText = (text: string): [start: number, end: number] => {
      const start = sourceLength;
      sourceParts.push(text);
      sourceLength += text.length;
      return [start, sourceLength];
    };

    const builder = new TapeBuilder(TOTAL_NODES);
    const rootId = builder.addContainer(NodeKind.Sequence, 0, 0);
    expectedRaw[rootId] = '';
    expectedKeyOf[rootId] = undefined;

    for (let row = 0; row < ROW_COUNT; row++) {
      const rowId = builder.addContainer(NodeKind.Mapping, 0, 0);
      builder.appendChild(rootId, rowId);
      const rowStart = sourceLength;
      let rowRaw = '';

      for (let field = 0; field < 4; field++) {
        const keyText = `k${row}_${field}`;
        const [keyStart, keyEnd] = allocText(keyText);
        const keyId = builder.addKey(
          keys.intern(keyText),
          keyStart,
          keyEnd,
        );
        builder.appendChild(rowId, keyId);
        expectedRaw[keyId] = keyText;
        expectedKeyOf[keyId] = keyText;

        const valueText = `v${row}_${field}`;
        const [valueStart, valueEnd] = allocText(valueText);
        const valueId = builder.addScalar(
          ScalarSubKind.String,
          valueStart,
          valueEnd,
        );
        builder.appendChild(rowId, valueId);
        expectedRaw[valueId] = valueText;
        expectedKeyOf[valueId] = undefined;

        rowRaw += keyText + valueText;
      }

      builder.setSpan(rowId, rowStart, sourceLength);
      expectedRaw[rowId] = rowRaw;
      expectedKeyOf[rowId] = undefined;
    }

    const itemBaseId = builder.count;
    expect(itemBaseId).toBe(90_001);
    for (let item = 0; item < ITEM_COUNT; item++) {
      const text = `item${item}`;
      const [start, end] = allocText(text);
      const itemId = builder.addScalar(ScalarSubKind.Number, start, end);
      builder.appendChild(rootId, itemId);
      expectedRaw[itemId] = text;
      expectedKeyOf[itemId] = undefined;
    }

    expect(builder.count).toBe(TOTAL_NODES);
    const sourceText = sourceParts.join('');
    builder.setSpan(rootId, 0, sourceLength);
    expectedRaw[rootId] = sourceText;
    const sourceBytes = sharedEncoder.encode(sourceText);
    const finished = builder.finish(rootId);
    expect(finished.nodeCount).toBe(TOTAL_NODES);

    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes,
      keys,
    });

    const initialSelection: SemanticSelection = {
      type: 'nodes',
      anchorId: rootId,
      focusId: rootId,
      nodeIds: [rootId],
    };
    store.setSelection(initialSelection);

    const originalRootChildren: NodeId[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      originalRootChildren.push(1 + row * 9);
    }
    for (let item = 0; item < ITEM_COUNT; item++) {
      originalRootChildren.push(itemBaseId + item);
    }
    expect(originalRootChildren).toHaveLength(19_999);
    let currentRootChildren = originalRootChildren.slice();

    const deletedIds: NodeId[] = [];
    const deletedSet = new Set<NodeId>();
    for (let k = 0; k < DELETED_ROW_COUNT; k++) {
      const rowIndex = k * 20;
      const rowId = 1 + rowIndex * 9;
      for (let offset = 0; offset < 9; offset++) {
        const nodeId = rowId + offset;
        deletedIds.push(nodeId);
        deletedSet.add(nodeId);
      }
    }
    for (let k = 0; k < DELETED_ITEM_COUNT; k++) {
      const itemIndex = k * 19;
      const itemId = itemBaseId + itemIndex;
      deletedIds.push(itemId);
      deletedSet.add(itemId);
    }
    expect(deletedIds).toHaveLength(DELETED_NODE_COUNT);
    expect(deletedSet.size).toBe(DELETED_NODE_COUNT);

    const slotSelection: SemanticSelection = {
      type: 'slot',
      parentId: rootId,
      index: 0,
    };

    for (let k = 0; k < DELETED_ROW_COUNT; k++) {
      const rowIndex = (DELETED_ROW_COUNT - 1 - k) * 20;
      const itemIndex = (DELETED_ITEM_COUNT - 1 - k) * 19;
      const rowId = 1 + rowIndex * 9;
      const itemId = itemBaseId + itemIndex;

      const rowPosition = currentRootChildren.indexOf(rowId);
      const itemPosition = currentRootChildren.indexOf(itemId);
      if (rowPosition < 0 || itemPosition < 0) {
        throw new Error(`Missing deletion target row=${rowId} item=${itemId}`);
      }

      const removals =
        rowPosition > itemPosition
          ? [
              { index: rowPosition, id: rowId },
              { index: itemPosition, id: itemId },
            ]
          : [
              { index: itemPosition, id: itemId },
              { index: rowPosition, id: rowId },
            ];

      store.dispatch({
        label: `delete-pair-${k}`,
        steps: removals.map((removal) => ({
          type: 'SpliceChildren' as const,
          parentId: rootId,
          index: removal.index,
          deleteCount: 1,
          insert: [] as readonly SerializedSubtree[],
        })),
        selectionAfter: slotSelection,
      });

      for (const removal of removals) {
        currentRootChildren.splice(removal.index, 1);
      }
    }

    expect(store.rev).toBe(500);
    expect(store.history.undoCount).toBe(500);
    expect(store.reader.childCount(rootId)).toBe(18_999);
    for (const id of deletedIds) {
      expect(store.reader.exists(id)).toBe(false);
    }

    const compacted = compactDocument(store.reader);
    expect(compacted.liveCount).toBe(95_000);
    expect(compacted.rootId).toBe(rootId);
    expect(getTapeNodeCount(compacted.tape)).toBe(95_000);
    expect(compacted.tape.length).toBeGreaterThanOrEqual(95_000 * 8);
    for (const id of deletedIds) {
      expect(compacted.idToSlot.get(id)).toBe(NONE_ID);
    }
    expect(compacted.idToSlot.get(rootId)).toBe(0);

    store.applyCompaction(store.rev, compacted.tape, compacted.idToSlot);
    expect(store.reader.idToSlot).not.toBeNull();
    expect(store.reader.idToSlot).toBe(compacted.idToSlot);

    const allocatedAfterCompaction = store.allocId();
    expect(allocatedAfterCompaction).toBeGreaterThanOrEqual(100_000);

    const reader = store.reader;
    let liveSeen = 0;
    let deletedSeen = 0;
    for (let id = 0; id < TOTAL_NODES; id++) {
      if (deletedSet.has(id)) {
        if (reader.exists(id)) {
          throw new Error(`Deleted node ${id} still exists after compaction`);
        }
        deletedSeen++;
        continue;
      }
      if (!reader.exists(id)) {
        throw new Error(`Live node ${id} missing after compaction`);
      }
      const raw = reader.rawText(id);
      if (raw !== expectedRaw[id]) {
        throw new Error(
          `Raw text mismatch for node ${id}: ${JSON.stringify(raw)} !== ${JSON.stringify(expectedRaw[id])}`,
        );
      }
      const expectedKey = expectedKeyOf[id];
      if (expectedKey !== undefined) {
        if (reader.keyOf(id) !== expectedKey) {
          throw new Error(
            `Key mismatch for node ${id}: ${reader.keyOf(id)} !== ${expectedKey}`,
          );
        }
      } else if (reader.keyOf(id) !== undefined) {
        throw new Error(`Unexpected key for node ${id}`);
      }
      liveSeen++;
    }
    expect(liveSeen).toBe(95_000);
    expect(deletedSeen).toBe(5_000);

    for (let i = 0; i < 500; i++) {
      if (!store.history.undo()) {
        throw new Error(`Undo ${i} failed`);
      }
    }
    expect(store.history.undo()).toBe(false);
    expect(store.history.redoCount).toBe(500);

    let resurrectedCount = 0;
    for (let id = 0; id < TOTAL_NODES; id++) {
      if (!reader.exists(id)) {
        throw new Error(`Node ${id} was not resurrected by undo`);
      }
      const raw = reader.rawText(id);
      if (raw !== expectedRaw[id]) {
        throw new Error(
          `Resurrected raw mismatch for node ${id}: ${JSON.stringify(raw)} !== ${JSON.stringify(expectedRaw[id])}`,
        );
      }
      const expectedKey = expectedKeyOf[id];
      if (expectedKey !== undefined) {
        if (reader.keyOf(id) !== expectedKey) {
          throw new Error(
            `Resurrected key mismatch for node ${id}: ${reader.keyOf(id)} !== ${expectedKey}`,
          );
        }
      } else if (reader.keyOf(id) !== undefined) {
        throw new Error(`Unexpected resurrected key for node ${id}`);
      }
      resurrectedCount++;
    }
    expect(resurrectedCount).toBe(TOTAL_NODES);

    if (reader.parent(rootId) !== NONE_ID) {
      throw new Error('Root parent is not NONE_ID after undo');
    }
    const restoredRootChildren: NodeId[] = [];
    for (const child of reader.childrenOf(rootId)) {
      restoredRootChildren.push(child);
    }
    if (restoredRootChildren.length !== originalRootChildren.length) {
      throw new Error(
        `Root child count ${restoredRootChildren.length} !== ${originalRootChildren.length}`,
      );
    }
    for (let i = 0; i < originalRootChildren.length; i++) {
      if (restoredRootChildren[i] !== originalRootChildren[i]) {
        throw new Error(
          `Root child order mismatch at ${i}: ${restoredRootChildren[i]} !== ${originalRootChildren[i]}`,
        );
      }
    }

    for (let row = 0; row < ROW_COUNT; row++) {
      const rowId = 1 + row * 9;
      if (reader.parent(rowId) !== rootId) {
        throw new Error(`Row ${rowId} parent mismatch`);
      }
      if (reader.childCount(rowId) !== 8) {
        throw new Error(`Row ${rowId} child count mismatch`);
      }
      const rowChildren: NodeId[] = [];
      for (const child of reader.childrenOf(rowId)) {
        rowChildren.push(child);
      }
      if (rowChildren.length !== 8) {
        throw new Error(`Row ${rowId} children length mismatch`);
      }
      for (let j = 0; j < 8; j++) {
        const expectedChild = rowId + 1 + j;
        if (rowChildren[j] !== expectedChild) {
          throw new Error(
            `Row ${rowId} child ${j} mismatch: ${rowChildren[j]} !== ${expectedChild}`,
          );
        }
        if (reader.parent(expectedChild) !== rowId) {
          throw new Error(`Child ${expectedChild} parent mismatch`);
        }
      }
      if (reader.nextSibling(rowId + 8) !== NONE_ID) {
        throw new Error(`Row ${rowId} last child sibling not NONE_ID`);
      }
    }

    for (let item = 0; item < ITEM_COUNT; item++) {
      const itemId = itemBaseId + item;
      if (reader.parent(itemId) !== rootId) {
        throw new Error(`Item ${itemId} parent mismatch`);
      }
      if (reader.childCount(itemId) !== 0) {
        throw new Error(`Item ${itemId} has unexpected children`);
      }
      if (reader.firstChild(itemId) !== NONE_ID) {
        throw new Error(`Item ${itemId} firstChild not NONE_ID`);
      }
    }

    expect(selectionEquals(store.selection(), initialSelection)).toBe(true);
    expect(store.allocId()).toBeGreaterThanOrEqual(100_000);

    for (let i = 0; i < 500; i++) {
      if (!store.history.redo()) {
        throw new Error(`Redo ${i} failed`);
      }
    }
    expect(store.history.redo()).toBe(false);

    let redoLiveCount = 0;
    for (let id = 0; id < TOTAL_NODES; id++) {
      const exists = reader.exists(id);
      if (deletedSet.has(id)) {
        if (exists) throw new Error(`Node ${id} should stay deleted after redo`);
      } else {
        if (!exists) throw new Error(`Live node ${id} missing after redo`);
        redoLiveCount++;
      }
    }
    expect(redoLiveCount).toBe(95_000);
    expect(selectionEquals(store.selection(), slotSelection)).toBe(true);
  }, 120_000);

  it('patches a single JSONC line losslessly while preserving comments, duplicate keys, and irregular whitespace', () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    const cleanBytes = patchDocumentBytes(store.reader);
    expectBytesEqual(cleanBytes, fixture.sourceBytes);
    expect(cleanBytes).not.toBe(fixture.sourceBytes);
    expect(cleanBytes.buffer).not.toBe(fixture.sourceBytes.buffer);

    const printer: DirtySubtreePrinter = (reader, id) =>
      sharedEncoder.encode(reader.rawText(id));

    store.dispatch({
      label: 'edit inner value',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.innerValue,
          value: '"patched-value"',
        },
      ],
    });

    const patchedBytes = patchDocumentBytes(store.reader, printer);
    const patchedText = sharedDecoder.decode(patchedBytes);
    const originalLines = fixture.source.split('\n');
    const patchedLines = patchedText.split('\n');
    expect(patchedLines).toHaveLength(originalLines.length);

    const changedLines: number[] = [];
    for (let i = 0; i < originalLines.length; i++) {
      if (patchedLines[i] !== originalLines[i]) changedLines.push(i);
    }
    expect(changedLines).toEqual([7]);
    expect(patchedLines[7]).toBe('        "inner" : "patched-value",');

    expect(patchedText).toContain('// top-level comment');
    expect(patchedText).toContain(
      '/* block comment\n       with irregular indent */',
    );
    expect(patchedText).toContain('"dup": 1');
    expect(patchedText).toContain('"dup"  :   2');
    expect(patchedText).toContain('        // duplicate keys below');
    expect(patchedText).toContain('    /* final block */');
    expect(patchedText).toContain(
      '"tail": "end" // trailing line comment',
    );
    expect(patchedText).toContain('    "notes"  :  "keep   spacing",');

    expect(store.history.undo()).toBe(true);
    const restoredBytes = patchDocumentBytes(store.reader, printer);
    expect(restoredBytes.byteLength).toBe(fixture.sourceBytes.byteLength);
    expect(sharedDecoder.decode(restoredBytes)).toBe(fixture.source);
  });

  it('reprints a structurally modified container while untouched sibling containers stay byte-identical', () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    const insertedId = store.allocId();
    const inserted: SerializedSubtree = {
      id: insertedId,
      kind: NodeKind.Scalar,
      subKind: ScalarSubKind.String,
      flags: 0,
      typeExt: 0,
      raw: '"added"',
      spanStart: 0,
      spanEnd: 0,
      children: [],
    };

    store.dispatch({
      label: 'insert flag',
      steps: [
        {
          type: 'SpliceChildren',
          parentId: fixture.nodes.flagsSequence,
          index: 1,
          deleteCount: 0,
          insert: [inserted],
        },
      ],
    });

    const structuralBytes = patchDocumentBytes(store.reader);
    const structuralText = sharedDecoder.decode(structuralBytes);
    const originalNested = fixture.source.slice(
      fixture.nestedSpan.start,
      fixture.nestedSpan.end,
    );

    expect(structuralText).toContain(originalNested);
    expect(structuralText).toContain('"dup": 1');
    expect(structuralText).toContain('"dup"  :   2');
    expect(structuralText).toContain('/* inner');
    expect(structuralText).toContain('[true, "added", false, "x"]');
    expect(structuralText).toContain('// top-level comment');
    expect(structuralText).toContain('    "title"  :  "jsonc fixture",');
    expect(structuralText).toContain('    /* final block */');
    expect(structuralText).toContain(
      '"tail": "end" // trailing line comment',
    );
  });

  it('handles empty roots and preserves dirtiness/structure flags during compaction', () => {
    const emptyReader = new DocReader();
    const emptyResult = compactDocument(emptyReader);
    expect(emptyResult.liveCount).toBe(0);
    expect(emptyResult.rootId).toBe(NONE_ID);
    expect(emptyResult.tape.length).toBe(0);
    expect(getTapeNodeCount(emptyResult.tape)).toBe(0);
    expect(patchDocumentBytes(emptyReader).length).toBe(0);

    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });
    store.dispatch({
      label: 'edit and structural change',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.innerValue,
          value: '"changed"',
        },
        {
          type: 'SpliceChildren',
          parentId: fixture.nodes.flagsSequence,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });

    const compacted = compactDocument(store.reader);
    expect(compacted.liveCount).toBe(fixture.nodeCount - 1);
    const hydrated = hydrateDocReader(
      serializeDocSnapshot(store.reader, true).snapshot,
    );
    expect(hydrated.rawText(fixture.nodes.innerValue)).toBe('"changed"');
    expect(hydrated.isDirty(fixture.rootId)).toBe(true);
    expect(hydrated.isStructureDirty(fixture.nodes.flagsSequence)).toBe(true);
    expect(hydrated.kind(fixture.nodes.flagsSequence)).toBe(NodeKind.Sequence);
    expect(hydrated.flags(fixture.nodes.dup2Key) & FLAG_IS_KEY).not.toBe(0);
    expect(hydrated.flags(fixture.nodes.nestedMapping) & FLAG_HAS_DUP_KEY).not.toBe(0);
  });
});

function createInMemoryWorker(options?: {
  readonly printer?: DirtySubtreePrinter;
  readonly useStructuredClone?: boolean;
  readonly asyncDelivery?: boolean;
}): {
  readonly worker: WorkerLike;
  readonly state: {
    terminated: boolean;
    terminateCalls: number;
    removeCalls: number;
    readonly listenerCount: number;
    readonly requests: WorkerRequest[];
    readonly transferSizes: number[];
  };
} {
  const listeners = new Set<WorkerMessageListener>();
  const requests: WorkerRequest[] = [];
  const transferSizes: number[] = [];
  const state = {
    terminated: false,
    terminateCalls: 0,
    removeCalls: 0,
    get listenerCount(): number {
      return listeners.size;
    },
    requests,
    transferSizes,
  };
  const clone = options?.useStructuredClone
    ? captureStructuredClone()
    : null;

  const worker: WorkerLike = {
    postMessage(message: unknown, transfer?: Transferable[]): void {
      if (state.terminated) throw new Error('worker terminated');
      const request = message as WorkerRequest;
      requests.push(request);
      transferSizes.push(transfer?.length ?? 0);

      let deliveredRequest = request;
      if (clone !== null) {
        deliveredRequest = clone(request, {
          transfer: transfer ?? [],
        }) as WorkerRequest;
      }

      const { response, transfer: responseTransfer } = handleWorkerRequest(
        deliveredRequest,
        options?.printer,
      );

      let deliveredResponse: unknown = response;
      if (clone !== null) {
        deliveredResponse = clone(response, {
          transfer: responseTransfer,
        });
      }

      const deliver = (): void => {
        for (const listener of Array.from(listeners)) {
          const event: WorkerMessageEvent = { data: deliveredResponse };
          listener(event);
        }
      };
      if (options?.asyncDelivery === true) {
        queueMicrotask(deliver);
      } else {
        deliver();
      }
    },
    addEventListener(type: 'message', listener: WorkerMessageListener): void {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(
      type: 'message',
      listener: WorkerMessageListener,
    ): void {
      if (type === 'message') {
        state.removeCalls++;
        listeners.delete(listener);
      }
    },
    terminate(): void {
      state.terminated = true;
      state.terminateCalls++;
    },
  };

  return { worker, state };
}

describe('WorkerEngine sync fallback and async RPC', () => {
  it('supports synchronous inline mode, custom printers, and disposal', async () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    const engine = new WorkerEngine();
    const syncCompacted = engine.compactSync(store.reader);
    expect(syncCompacted.liveCount).toBe(fixture.nodeCount);
    expect(syncCompacted.rootId).toBe(fixture.rootId);

    const asyncCompacted = await engine.compact(store.reader);
    expect(asyncCompacted.liveCount).toBe(syncCompacted.liveCount);
    expect(asyncCompacted.rootId).toBe(fixture.rootId);
    expect(getTapeNodeCount(asyncCompacted.tape)).toBe(fixture.nodeCount);

    store.dispatch({
      label: 'edit',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.innerValue,
          value: '"sync-patched"',
        },
      ],
    });

    const printer: DirtySubtreePrinter = (reader, id) =>
      sharedEncoder.encode(reader.rawText(id));
    const syncBytes = engine.patchBytesSync(store.reader, printer);
    const asyncBytes = await engine.patchBytes(store.reader, printer);
    expectBytesEqual(asyncBytes, syncBytes);
    expect(sharedDecoder.decode(syncBytes)).toContain(
      '"inner" : "sync-patched",',
    );

    const defaultSyncBytes = engine.patchBytesSync(store.reader);
    expect(sharedDecoder.decode(defaultSyncBytes)).toBe(
      sharedDecoder.decode(syncBytes),
    );
    const defaultAsyncBytes = await engine.patchBytes(store.reader);
    expect(sharedDecoder.decode(defaultAsyncBytes)).toBe(
      sharedDecoder.decode(syncBytes),
    );

    engine.dispose();
    engine.dispose();
    expect(() => engine.compactSync(store.reader)).toThrow(/disposed/);
    await expect(engine.compact(store.reader)).rejects.toThrow(/disposed/);
    expect(() => engine.patchBytesSync(store.reader)).toThrow(/disposed/);
    await expect(engine.patchBytes(store.reader)).rejects.toThrow(/disposed/);

    const disposable = new WorkerEngine();
    disposable[DISPOSE_SYMBOL]();
    expect(() => disposable.compactSync(store.reader)).toThrow(/disposed/);
  });

  it('round-trips compact() and patchBytes() through a structured-cloning WorkerLike RPC channel', async () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });
    store.dispatch({
      label: 'edit',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.innerValue,
          value: '"rpc-patched"',
        },
      ],
    });

    const { worker, state } = createInMemoryWorker({
      useStructuredClone: true,
    });
    const engine = new WorkerEngine(worker);

    const compacted = await engine.compact(store.reader);
    expect(compacted.liveCount).toBe(fixture.nodeCount);
    expect(compacted.rootId).toBe(fixture.rootId);
    expect(getTapeNodeCount(compacted.tape)).toBe(fixture.nodeCount);
    expect(compacted.idToSlot.get(fixture.rootId)).toBe(0);
    expect(compacted.idToSlot.get(fixture.nodes.innerValue)).not.toBe(NONE_ID);

    // The source reader was not detached thanks to cloned snapshot buffers.
    expect(store.reader.rawText(fixture.nodes.innerValue)).toBe(
      '"rpc-patched"',
    );
    expect(store.reader.keyOf(fixture.nodes.dup2Key)).toBe('dup');

    store.applyCompaction(store.rev, compacted.tape, compacted.idToSlot);
    expect(store.reader.rawText(fixture.nodes.innerValue)).toBe(
      '"rpc-patched"',
    );
    expect(store.reader.keyOf(fixture.nodes.dup2Key)).toBe('dup');
    expect(store.reader.exists(fixture.nodes.tailValue)).toBe(true);

    const localBytes = patchDocumentBytes(store.reader);
    const rpcBytes = await engine.patchBytes(store.reader);
    expectBytesEqual(rpcBytes, localBytes);
    expect(sharedDecoder.decode(rpcBytes)).toContain(
      '"inner" : "rpc-patched",',
    );
    expect(state.requests.map((request) => request.type)).toEqual([
      'compact',
      'patchBytes',
    ]);
    expect(state.transferSizes.every((size) => size > 0)).toBe(true);

    engine.dispose();
    expect(state.terminated).toBe(true);
    expect(state.terminateCalls).toBe(1);
    expect(state.removeCalls).toBe(1);
    expect(state.listenerCount).toBe(0);
  });

  it('handles worker errors, invalid snapshots, and rejects pending requests on dispose()', async () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    const { snapshot } = serializeDocSnapshot(store.reader, true);
    const badSnapshot: SerializedDocSnapshot = {
      ...snapshot,
      tapeByteOffset: 1_000_000_000,
    };
    const badResult = handleWorkerRequest({
      id: 7,
      type: 'compact',
      snapshot: badSnapshot,
    });
    expect(badResult.response.ok).toBe(false);
    if (!badResult.response.ok) {
      expect(badResult.response.error.length).toBeGreaterThan(0);
    }
    expect(badResult.transfer).toEqual([]);

    const errorWorker = (() => {
      const listeners = new Set<WorkerMessageListener>();
      const worker: WorkerLike = {
        postMessage(message: unknown): void {
          const request = message as WorkerRequest;
          queueMicrotask(() => {
            for (const listener of Array.from(listeners)) {
              listener({
                data: { id: request.id, ok: false, error: 'rpc boom' },
              } as WorkerMessageEvent);
            }
          });
        },
        addEventListener(type: 'message', listener: WorkerMessageListener): void {
          if (type === 'message') listeners.add(listener);
        },
        removeEventListener(
          type: 'message',
          listener: WorkerMessageListener,
        ): void {
          if (type === 'message') listeners.delete(listener);
        },
      };
      return worker;
    })();

    const errorEngine = new WorkerEngine({ worker: errorWorker });
    await expect(errorEngine.compact(store.reader)).rejects.toThrow('rpc boom');
    await expect(errorEngine.patchBytes(store.reader)).rejects.toThrow(
      'rpc boom',
    );
    errorEngine.dispose();

    const throwingWorker: WorkerLike = {
      postMessage(): void {
        throw new Error('post failed');
      },
      addEventListener(): void {},
      removeEventListener(): void {},
    };
    const throwingEngine = new WorkerEngine(throwingWorker);
    await expect(throwingEngine.compact(store.reader)).rejects.toThrow(
      'post failed',
    );
    await expect(throwingEngine.patchBytes(store.reader)).rejects.toThrow(
      'post failed',
    );
    throwingEngine.dispose();

    const { worker: slowWorker, state: slowState } = createInMemoryWorker({
      useStructuredClone: true,
      asyncDelivery: true,
    });
    const slowEngine = new WorkerEngine(slowWorker);
    const pending = slowEngine.compact(store.reader);
    slowEngine.dispose();
    expect(slowState.terminated).toBe(true);
    expect(slowState.listenerCount).toBe(0);
    await expect(pending).rejects.toThrow(/disposed/);
    await Promise.resolve();
  });

  it('emits reader.triviaOf around dirty nodes and stitched/reprinted containers', () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });
    store.dispatch({
      label: 'set trivia on dirty scalar',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: fixture.nodes.innerValue,
          trivia: { leading: '/* lead */', trailing: ' /* trail */' },
        },
      ],
    });

    const customPrinter: DirtySubtreePrinter = (reader, id) =>
      sharedEncoder.encode(reader.rawText(id));
    const triviaPrinter: DirtySubtreePrinter = (reader, id) => {
      const trivia = reader.triviaOf(id);
      return sharedEncoder.encode(
        `${trivia?.leading ?? ''}${reader.rawText(id)}${trivia?.trailing ?? ''}`,
      );
    };

    for (const printer of [undefined, customPrinter, triviaPrinter]) {
      const bytes = patchDocumentBytes(store.reader, printer);
      const text = sharedDecoder.decode(bytes);
      expect(text.split('/* lead */').length - 1).toBe(1);
      expect(text.split(' /* trail */').length - 1).toBe(1);
      expect(text).toContain('/* lead */"value" /* trail */');
      expect(text).toContain('"inner" : /* lead */"value" /* trail */,');
      expect(text).toContain('// top-level comment');
    }

    const direct = sharedDecoder.decode(
      defaultPrintDirtySubtree(store.reader, fixture.nodes.innerValue),
    );
    expect(direct).toBe('/* lead */"value" /* trail */');

    // A structurally dirty container with its own trivia is re-printed rather
    // than stitched, and still emits its trivia exactly once.
    store.dispatch({
      label: 'structural container trivia',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: fixture.nodes.flagsSequence,
          trivia: { leading: '/* seq lead */', trailing: ' /* seq trail */' },
        },
        {
          type: 'SpliceChildren',
          parentId: fixture.nodes.flagsSequence,
          index: 3,
          deleteCount: 0,
          insert: [
            {
              id: store.allocId(),
              kind: NodeKind.Scalar,
              subKind: ScalarSubKind.String,
              flags: 0,
              typeExt: 0,
              raw: '"y"',
              spanStart: 0,
              spanEnd: 0,
              children: [],
            },
          ],
        },
      ],
    });
    const containerText = sharedDecoder.decode(
      patchDocumentBytes(store.reader),
    );
    expect(containerText.split('/* seq lead */').length - 1).toBe(1);
    expect(containerText.split(' /* seq trail */').length - 1).toBe(1);
    expect(containerText).toContain(
      '/* seq lead */[true, false, "x", "y"] /* seq trail */',
    );
  });

  it('replaces stale outer source slices with root trivia updates', () => {
    const source = '/* stale lead */\n{"a":1}\n/* stale trail */';
    const sourceBytes = sharedEncoder.encode(source);
    const openIndex = source.indexOf('{');
    const closeIndex = source.indexOf('}');
    const keyStart = source.indexOf('"a"');
    const valueStart = source.indexOf('1');
    const keys = new KeyInternTable();
    const builder = new TapeBuilder(8);
    const rootId = builder.addContainer(
      NodeKind.Mapping,
      openIndex,
      closeIndex + 1,
    );
    const keyId = builder.addKey(keys.intern('a'), keyStart, keyStart + 3);
    const valueId = builder.addScalar(ScalarSubKind.Number, valueStart, valueStart + 1);
    builder.appendChild(rootId, keyId);
    builder.appendChild(rootId, valueId);
    const finished = builder.finish(rootId);
    const store = new DocStore({
      tape: finished.tape,
      rootId,
      sourceBytes,
      keys,
    });

    store.dispatch({
      label: 'root trivia',
      steps: [
        {
          type: 'SetTrivia',
          nodeId: rootId,
          trivia: {
            leading: '/* new lead */\n',
            trailing: '\n/* new trail */',
          },
        },
      ],
    });

    const patchedBytes = patchDocumentBytes(store.reader);
    const patchedText = sharedDecoder.decode(patchedBytes);
    expect(patchedText).toBe('/* new lead */\n{"a":1}\n/* new trail */');
    expect(patchedText).not.toContain('stale');

    const customBytes = patchDocumentBytes(store.reader, (reader, id) =>
      sharedEncoder.encode(reader.rawText(id)),
    );
    expect(sharedDecoder.decode(customBytes)).toBe(
      '/* new lead */\n{"a":1}\n/* new trail */',
    );
  });

  it('serializes and hydrates overlay patches, dirty bits, and compacted slot pages', () => {
    const fixture = buildJsoncFixture();
    const store = new DocStore({
      tape: fixture.tape,
      rootId: fixture.rootId,
      sourceBytes: fixture.sourceBytes,
      keys: fixture.keys,
    });

    store.dispatch({
      label: 'overlay edits',
      steps: [
        {
          type: 'SetScalar',
          nodeId: fixture.nodes.innerValue,
          value: '"hydrated-edit"',
        },
        {
          type: 'SetAttr',
          nodeId: fixture.nodes.titleValue,
          key: 'meta',
          value: { ok: true, tags: ['a', 'b'] },
        },
        {
          type: 'SetTrivia',
          nodeId: fixture.nodes.tailValue,
          trivia: { leading: '// lead', trailing: '// trail' },
        },
        {
          type: 'SpliceChildren',
          parentId: fixture.nodes.flagsSequence,
          index: 0,
          deleteCount: 1,
          insert: [],
        },
      ],
    });

    const { snapshot, transfer } = serializeDocSnapshot(store.reader, true);
    expect(transfer.length).toBeGreaterThan(0);
    expect(snapshot.tapeNodeCount).toBe(fixture.nodeCount);
    expect(snapshot.tapeLength).toBe(fixture.tape.length);
    expect(snapshot.keys).toEqual(fixture.keys.toArray());

    const hydrated = hydrateDocReader(snapshot);
    expect(hydrated.rev).toBe(store.reader.rev);
    expect(hydrated.rootId).toBe(fixture.rootId);
    expect(hydrated.idToSlot).toBeNull();
    expect(hydrated.rawText(fixture.nodes.innerValue)).toBe(
      '"hydrated-edit"',
    );
    expect(hydrated.attrsOf(fixture.nodes.titleValue)).toEqual({
      meta: { ok: true, tags: ['a', 'b'] },
    });
    expect(hydrated.triviaOf(fixture.nodes.tailValue)).toEqual({
      leading: '// lead',
      trailing: '// trail',
    });
    expect(hydrated.isDirty(fixture.rootId)).toBe(true);
    expect(hydrated.isDirty(fixture.nodes.innerValue)).toBe(true);
    expect(hydrated.isStructureDirty(fixture.nodes.flagsSequence)).toBe(true);
    expect(hydrated.keyOf(fixture.nodes.dup2Key)).toBe('dup');
    expect(hydrated.childCount(fixture.nodes.flagsSequence)).toBe(2);

    const compacted = compactDocument(store.reader);
    store.applyCompaction(store.rev, compacted.tape, compacted.idToSlot);
    expect(store.reader.idToSlot).not.toBeNull();

    const compactSnapshot = serializeDocSnapshot(store.reader, true).snapshot;
    expect(compactSnapshot.idToSlotPages.length).toBeGreaterThan(0);
    const hydratedCompacted = hydrateDocReader(compactSnapshot);
    expect(hydratedCompacted.idToSlot).not.toBeNull();
    expect(hydratedCompacted.rawText(fixture.nodes.innerValue)).toBe(
      '"hydrated-edit"',
    );
    expect(hydratedCompacted.keyOf(fixture.nodes.dup2Key)).toBe('dup');
    expect(hydratedCompacted.attrsOf(fixture.nodes.titleValue)).toEqual({
      meta: { ok: true, tags: ['a', 'b'] },
    });
    expect(hydratedCompacted.triviaOf(fixture.nodes.tailValue)).toEqual({
      leading: '// lead',
      trailing: '// trail',
    });
    expect(hydratedCompacted.isStructureDirty(fixture.nodes.flagsSequence)).toBe(
      true,
    );
  });
});
