import { describe, expect, it } from 'vitest';
import { DocStore, type DocReader, type NodeId } from '@typetree/core';
import {
  buildJsonCommentDescriptor,
  mappingPairsOf,
  parseJsonc,
} from '../src/index.js';
import {
  TABLE_MAP_KEY_COL,
  buildJsonDataTableMeta,
  createJsonNodeDescriber,
  createJsonViewStateStore,
} from '../src/lenses/index.js';

const encoder = new TextEncoder();

function parseReader(text: string): {
  readonly store: DocStore;
  readonly reader: DocReader;
  readonly rootId: NodeId;
} {
  const bytes = encoder.encode(text);
  const parsed = parseJsonc(bytes);
  const store = new DocStore({
    tape: parsed.tape,
    rootId: parsed.rootId,
    sourceBytes: bytes,
    keys: parsed.keys,
    initialTrivia: parsed.trivia,
  });
  return { store, reader: store.reader, rootId: store.reader.rootId };
}

function findPair(
  reader: DocReader,
  mappingId: NodeId,
  key: string,
): ReturnType<typeof mappingPairsOf>[number] {
  const pair = mappingPairsOf(reader, mappingId).find(
    (entry) => entry.key === key,
  );
  if (pair === undefined) throw new Error(`Missing mapping pair "${key}"`);
  return pair;
}

describe('Wave 6D-1 buildJsonCommentDescriptor', () => {
  it('builds line and multi-line line-comment descriptors', () => {
    const single = buildJsonCommentDescriptor('// hello', 42);
    expect(single).toEqual({
      text: 'hello',
      raw: '// hello',
      prefix: '//',
      style: 'line',
      editable: true,
      ownerNodeId: 42,
    });
    expect(single).not.toHaveProperty('suffix');
    expect(single).not.toHaveProperty('expanded');

    const multi = buildJsonCommentDescriptor('// hello\n// world', 42);
    expect(multi).toEqual({
      text: 'hello\nworld',
      raw: '// hello\n// world',
      prefix: '//',
      style: 'line',
      editable: true,
      ownerNodeId: 42,
    });
  });

  it('builds block and JSDoc comment descriptors', () => {
    expect(buildJsonCommentDescriptor('/* todo */', 7)).toEqual({
      text: 'todo',
      raw: '/* todo */',
      prefix: '/*',
      suffix: '*/',
      style: 'block',
      editable: true,
      ownerNodeId: 7,
    });

    expect(
      buildJsonCommentDescriptor('/**\n * line one\n * line two\n */', 7),
    ).toEqual({
      text: 'line one\nline two',
      raw: '/**\n * line one\n * line two\n */',
      prefix: '/*',
      suffix: '*/',
      style: 'block',
      editable: true,
      ownerNodeId: 7,
    });

    // A '//' inside a block comment does not change the style.
    expect(buildJsonCommentDescriptor('/* see // note */', 7)?.style).toBe(
      'block',
    );
  });

  it('returns undefined for blank or missing raw comments', () => {
    expect(buildJsonCommentDescriptor(undefined, 1)).toBeUndefined();
    expect(buildJsonCommentDescriptor('', 1)).toBeUndefined();
    expect(buildJsonCommentDescriptor('   ', 1)).toBeUndefined();
    expect(buildJsonCommentDescriptor('\n\t\r\n', 1)).toBeUndefined();
  });

  it('forwards expanded only when explicitly true', () => {
    const expanded = buildJsonCommentDescriptor('// note', 5, true);
    expect(expanded?.expanded).toBe(true);

    const notExpanded = buildJsonCommentDescriptor('// note', 5, false);
    expect(notExpanded).not.toHaveProperty('expanded');

    const defaulted = buildJsonCommentDescriptor('// note', 5);
    expect(defaulted).not.toHaveProperty('expanded');
  });
});

describe('Wave 6D-1 per-comment fold expansion viewState', () => {
  it('tracks comment expansion with change-only notifications and clears on clear()', () => {
    const viewState = createJsonViewStateStore();
    let notifications = 0;
    const dispose = viewState.subscribe(() => {
      notifications += 1;
    });

    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(false);

    viewState.setCommentExpanded?.(10, 'leading', true);
    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(true);
    expect(notifications).toBe(1);

    // Setting the same value must not notify.
    viewState.setCommentExpanded?.(10, 'leading', true);
    expect(notifications).toBe(1);

    // Falsy no-op also must not notify.
    viewState.setCommentExpanded?.(10, 'trailing', false);
    expect(notifications).toBe(1);

    viewState.setCommentExpanded?.(10, 'leading', false);
    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(false);
    expect(notifications).toBe(2);

    viewState.setCommentExpanded?.(10, 'leading', false);
    expect(notifications).toBe(2);

    expect(viewState.toggleCommentExpanded?.(10, 'leading')).toBe(true);
    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(true);
    expect(notifications).toBe(3);

    expect(viewState.toggleCommentExpanded?.(10, 'leading')).toBe(false);
    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(false);
    expect(notifications).toBe(4);

    // Placements are independent per node.
    viewState.setCommentExpanded?.(10, 'dangling', true);
    expect(viewState.isCommentExpanded?.(10, 'dangling')).toBe(true);
    expect(viewState.isCommentExpanded?.(10, 'leading')).toBe(false);
    expect(viewState.isCommentExpanded?.(11, 'dangling')).toBe(false);
    expect(notifications).toBe(5);

    viewState.clear();
    expect(viewState.isCommentExpanded?.(10, 'dangling')).toBe(false);
    expect(notifications).toBe(6);

    // Clearing an already-empty store is a no-op.
    viewState.clear();
    expect(notifications).toBe(6);

    dispose();
  });
});

describe('Wave 6D-1 createJsonNodeDescriber comments', () => {
  const source = [
    '// root lead',
    '{',
    '  // lead a',
    '  "a": 1, // trail a',
    '  // lead arr',
    '  "arr": [',
    '    /* elem lead */ 2, // elem trail',
    '    3',
    '  ],',
    '  // empty lead',
    '  "empty": { /* todo */ }',
    '  // inside object',
    '}',
    '// root tail',
    '',
  ].join('\n');

  it('maps root, KV key/value, array item, and empty container comments', () => {
    const { reader, rootId } = parseReader(source);
    const viewState = createJsonViewStateStore();
    const describe = createJsonNodeDescriber({ viewState });

    const rootDesc = describe(reader, rootId);
    expect(rootDesc.leadingComment).toMatchObject({
      text: 'root lead',
      prefix: '//',
      style: 'line',
      ownerNodeId: rootId,
    });
    expect(rootDesc.trailingComment).toMatchObject({
      text: 'root tail',
      prefix: '//',
      style: 'line',
      ownerNodeId: rootId,
    });
    expect(rootDesc.danglingComment).toMatchObject({
      text: 'inside object',
      prefix: '//',
      style: 'line',
      ownerNodeId: rootId,
    });

    const pairA = findPair(reader, rootId, 'a');
    const keyDesc = describe(reader, pairA.keyId);
    expect(keyDesc.leadingComment).toMatchObject({
      text: 'lead a',
      ownerNodeId: pairA.keyId,
    });
    expect(keyDesc.trailingComment).toBeUndefined();
    expect(keyDesc.danglingComment).toBeUndefined();

    const valueDesc = describe(reader, pairA.valueId);
    expect(valueDesc.trailingComment).toMatchObject({
      text: 'trail a',
      ownerNodeId: pairA.valueId,
    });

    const arrId = findPair(reader, rootId, 'arr').valueId;
    const items = Array.from(reader.childrenOf(arrId));
    const firstItemDesc = describe(reader, items[0]!);
    expect(firstItemDesc.leadingComment).toMatchObject({
      text: 'elem lead',
      prefix: '/*',
      suffix: '*/',
      style: 'block',
      ownerNodeId: items[0]!,
    });
    expect(firstItemDesc.trailingComment).toMatchObject({
      text: 'elem trail',
      prefix: '//',
      style: 'line',
      ownerNodeId: items[0]!,
    });
    const secondItemDesc = describe(reader, items[1]!);
    expect(secondItemDesc.leadingComment).toBeUndefined();
    expect(secondItemDesc.trailingComment).toBeUndefined();

    const emptyId = findPair(reader, rootId, 'empty').valueId;
    const emptyDesc = describe(reader, emptyId);
    expect(emptyDesc.danglingComment).toMatchObject({
      text: 'todo',
      prefix: '/*',
      suffix: '*/',
      style: 'block',
      ownerNodeId: emptyId,
    });
  });

  it('keeps leading/trailing but omits dangling on collapsed containers', () => {
    const collapsedSource = [
      '{',
      '  "c": /* c lead */ {',
      '    "x": 1',
      '    // c dangling',
      '  } // c trail',
      '}',
      '',
    ].join('\n');
    const { reader, rootId } = parseReader(collapsedSource);
    const viewState = createJsonViewStateStore();
    const describe = createJsonNodeDescriber({ viewState });
    const cId = findPair(reader, rootId, 'c').valueId;

    const expanded = describe(reader, cId);
    expect(expanded.container).toBe('kv-grid');
    expect(expanded.leadingComment?.text).toBe('c lead');
    expect(expanded.trailingComment?.text).toBe('c trail');
    expect(expanded.danglingComment?.text).toBe('c dangling');

    viewState.setCollapsed(cId, true);
    const collapsed = describe(reader, cId);
    expect(collapsed.collapsed).toBe(true);
    expect(collapsed.leadingComment?.text).toBe('c lead');
    expect(collapsed.trailingComment?.text).toBe('c trail');
    expect(collapsed.danglingComment).toBeUndefined();
  });

  it('omits all comment descriptors when showComments is false', () => {
    const { reader, rootId } = parseReader(source);
    const viewState = createJsonViewStateStore();
    const describe = createJsonNodeDescriber({ viewState, showComments: false });

    const rootDesc = describe(reader, rootId);
    expect(rootDesc.leadingComment).toBeUndefined();
    expect(rootDesc.trailingComment).toBeUndefined();
    expect(rootDesc.danglingComment).toBeUndefined();

    const pairA = findPair(reader, rootId, 'a');
    expect(describe(reader, pairA.keyId).leadingComment).toBeUndefined();
    expect(describe(reader, pairA.valueId).trailingComment).toBeUndefined();

    const arrId = findPair(reader, rootId, 'arr').valueId;
    const firstItemId = Array.from(reader.childrenOf(arrId))[0]!;
    expect(describe(reader, firstItemId).leadingComment).toBeUndefined();
    expect(describe(reader, firstItemId).trailingComment).toBeUndefined();

    const emptyId = findPair(reader, rootId, 'empty').valueId;
    expect(describe(reader, emptyId).danglingComment).toBeUndefined();
  });

  it('marks a comment expanded when viewState toggles it', () => {
    const { reader, rootId } = parseReader(source);
    const viewState = createJsonViewStateStore();
    const describe = createJsonNodeDescriber({ viewState });
    const pairA = findPair(reader, rootId, 'a');

    expect(describe(reader, pairA.keyId).leadingComment).not.toHaveProperty(
      'expanded',
    );

    expect(viewState.toggleCommentExpanded?.(pairA.keyId, 'leading')).toBe(
      true,
    );
    expect(describe(reader, pairA.keyId).leadingComment?.expanded).toBe(true);

    expect(viewState.toggleCommentExpanded?.(pairA.keyId, 'leading')).toBe(
      false,
    );
    expect(describe(reader, pairA.keyId).leadingComment).not.toHaveProperty(
      'expanded',
    );
  });

  it('passes showComments through to DataTableMeta comments', () => {
    const tableSource = [
      '[',
      '  // row lead',
      '  { "port": 80 },',
      '  { "port": 81 }',
      ']',
      '',
    ].join('\n');
    const { reader, rootId } = parseReader(tableSource);
    const withComments = createJsonNodeDescriber()(reader, rootId);
    expect(withComments.tableMeta?.getCellComment).toBeTypeOf('function');
    expect(withComments.tableMeta?.getRowComment).toBeTypeOf('function');

    const hidden = createJsonNodeDescriber({ showComments: false })(
      reader,
      rootId,
    );
    expect(hidden.tableMeta?.getCellComment).toBeUndefined();
    expect(hidden.tableMeta?.getRowComment).toBeUndefined();
  });
});

describe('Wave 6D-1 DataTable meta comments', () => {
  it('returns row and aggregated cell comments for object-array tables', () => {
    const source = [
      '[',
      '  // row 1 lead',
      '  {',
      '    // port lead',
      '    "port": 80, // port trail',
      '    "host": "a"',
      '  }, // row 1 trail',
      '  {',
      '    "port": 81,',
      '    "host": "b"',
      '  }',
      ']',
      '',
    ].join('\n');
    const { reader, rootId } = parseReader(source);
    const rows = Array.from(reader.childrenOf(rootId));
    const row0 = rows[0]!;
    const row1 = rows[1]!;
    const portPair = findPair(reader, row0, 'port');

    const meta = buildJsonDataTableMeta(reader, rootId);
    expect(meta.getCellComment).toBeTypeOf('function');
    expect(meta.getRowComment).toBeTypeOf('function');

    const row0Comment = meta.getRowComment?.(row0);
    expect(row0Comment).toMatchObject({
      leading: { text: 'row 1 lead', ownerNodeId: row0 },
      trailing: { text: 'row 1 trail', ownerNodeId: row0 },
      leadingTargetNodeId: row0,
      trailingTargetNodeId: row0,
    });
    expect(meta.getRowComment?.(row1)).toBeUndefined();

    const portComment = meta.getCellComment?.(row0, 'port');
    expect(portComment).toMatchObject({
      leading: { text: 'port lead', ownerNodeId: portPair.keyId },
      trailing: { text: 'port trail', ownerNodeId: portPair.valueId },
      leadingTargetNodeId: portPair.keyId,
      trailingTargetNodeId: portPair.valueId,
    });
    expect(meta.getCellComment?.(row0, 'host')).toBeUndefined();
    expect(meta.getCellComment?.(row1, 'port')).toBeUndefined();
    expect(meta.getCellComment?.(row1, 'missing')).toBeUndefined();
  });

  it('returns row, $key, and inner property comments for homogeneous-map tables', () => {
    const source = [
      '{',
      '  // alpha row lead',
      '  "alpha": {',
      '    // x lead',
      '    "x": 1, // x trail',
      '    "y": 2',
      '  }, // alpha row trail',
      '  "beta": {',
      '    "x": 3,',
      '    "y": 4',
      '  }',
      '}',
      '',
    ].join('\n');
    const { reader, rootId } = parseReader(source);
    const alphaPair = findPair(reader, rootId, 'alpha');
    const betaPair = findPair(reader, rootId, 'beta');
    const rowId = alphaPair.valueId;
    const rowKeyId = alphaPair.keyId;
    const xPair = findPair(reader, rowId, 'x');

    const meta = buildJsonDataTableMeta(reader, rootId);
    expect(meta.getCellComment).toBeTypeOf('function');
    expect(meta.getRowComment).toBeTypeOf('function');

    const rowComment = meta.getRowComment?.(rowId);
    expect(rowComment).toMatchObject({
      leading: { text: 'alpha row lead', ownerNodeId: rowKeyId },
      trailing: { text: 'alpha row trail', ownerNodeId: rowId },
      leadingTargetNodeId: rowKeyId,
      trailingTargetNodeId: rowId,
    });
    expect(meta.getRowComment?.(betaPair.valueId)).toBeUndefined();

    const keyCellComment = meta.getCellComment?.(rowId, TABLE_MAP_KEY_COL);
    expect(keyCellComment).toMatchObject({
      leading: { text: 'alpha row lead', ownerNodeId: rowKeyId },
      leadingTargetNodeId: rowKeyId,
    });
    expect(keyCellComment?.trailing).toBeUndefined();

    const xComment = meta.getCellComment?.(rowId, 'x');
    expect(xComment).toMatchObject({
      leading: { text: 'x lead', ownerNodeId: xPair.keyId },
      trailing: { text: 'x trail', ownerNodeId: xPair.valueId },
      leadingTargetNodeId: xPair.keyId,
      trailingTargetNodeId: xPair.valueId,
    });
    expect(meta.getCellComment?.(rowId, 'y')).toBeUndefined();
    expect(
      meta.getCellComment?.(betaPair.valueId, TABLE_MAP_KEY_COL),
    ).toBeUndefined();
  });

  it('omits comment lookups when showComments is false or there is no trivia', () => {
    const commented = parseReader(
      ['[', '  // row lead', '  { "port": 80 }', ']', ''].join('\n'),
    );
    const hidden = buildJsonDataTableMeta(commented.reader, commented.rootId, {
      showComments: false,
    });
    expect(hidden.getCellComment).toBeUndefined();
    expect(hidden.getRowComment).toBeUndefined();

    const plain = parseReader('[{"port": 80}]');
    const plainMeta = buildJsonDataTableMeta(plain.reader, plain.rootId);
    expect(plainMeta.getCellComment).toBeUndefined();
    expect(plainMeta.getRowComment).toBeUndefined();
  });
});
