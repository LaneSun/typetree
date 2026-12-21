import type { DocReader } from './reader.js';
import {
  normalizeTriviaEntry,
  type PatchNode,
  type TriviaEntry,
} from './overlay.js';
import {
  FLAG_HAS_TRIVIA,
  FLAG_IS_KEY,
  META_FLAGS_MASK,
  NONE_ID,
  NodeKind,
  TraitBit,
  getTapeNodeCount,
  type NodeId,
  type ScalarSubKind,
} from './tape.js';

export interface SerializedSubtree {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly subKind: number;
  readonly flags: number;
  readonly typeExt: number;
  readonly raw?: string;
  readonly keyId?: number;
  readonly attrs?: Record<string, unknown>;
  readonly trivia?: TriviaEntry;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly children: readonly SerializedSubtree[];
}

export interface SpliceChildrenStep {
  readonly type: 'SpliceChildren';
  readonly parentId: NodeId;
  readonly index: number;
  readonly deleteCount: number;
  readonly insert: readonly SerializedSubtree[];
}

export interface MoveChildrenStep {
  readonly type: 'MoveChildren';
  readonly parentId: NodeId;
  readonly fromIndex: number;
  readonly count: number;
  readonly toIndex: number;
}

export interface ReparentOrigin {
  readonly nodeId: NodeId;
  readonly oldParentId: NodeId;
  readonly oldIndex: number;
}

export interface ReparentStep {
  readonly type: 'Reparent';
  readonly nodeIds: readonly NodeId[];
  readonly newParentId: NodeId;
  readonly newIndex: number;
  readonly restoreOrigins?: readonly ReparentOrigin[];
}

export interface SetScalarStep {
  readonly type: 'SetScalar';
  readonly nodeId: NodeId;
  readonly value: string;
  readonly subKind?: ScalarSubKind;
  readonly clearRawOverride?: boolean;
  readonly prevKeyId?: number;
}

export interface SetAttrStep {
  readonly type: 'SetAttr';
  readonly nodeId: NodeId;
  readonly key: string;
  readonly value: unknown;
}

export interface SetTriviaStep {
  readonly type: 'SetTrivia';
  readonly nodeId: NodeId;
  readonly trivia: TriviaEntry | undefined;
  readonly clearTriviaOverride?: boolean;
  readonly prevFlags?: number;
}

export interface NewNodeSpec {
  readonly id?: NodeId;
  readonly kind: NodeKind;
  readonly subKind?: number;
  readonly flags?: number;
  readonly typeExt?: number;
  readonly raw?: string;
  readonly key?: string;
  readonly keyId?: number;
  readonly attrs?: Record<string, unknown>;
  readonly trivia?: TriviaEntry;
  readonly spanStart?: number;
  readonly spanEnd?: number;
  readonly children?: readonly NewNodeSpec[];
}

export interface ReplaceRootStep {
  readonly type: 'ReplaceRoot';
  readonly newKind: NodeKind;
  readonly newSubKind?: number;
  readonly newRaw?: string;
  readonly insertChildren?: readonly NewNodeSpec[];
}

export type Step =
  | SpliceChildrenStep
  | MoveChildrenStep
  | ReparentStep
  | SetScalarStep
  | SetAttrStep
  | SetTriviaStep
  | ReplaceRootStep;

export interface ViewStateEffect {
  readonly viewId?: string;
  readonly nodeId: NodeId;
  readonly key: string;
  readonly prev: unknown;
  readonly next: unknown;
}

export interface Transaction {
  readonly steps: readonly Step[];
  readonly viewEffects?: readonly ViewStateEffect[];
  readonly selectionBefore?: SemanticSelection | null;
  readonly selectionAfter?: SemanticSelection | null;
  readonly label: string;
  readonly origin?: string;
  readonly groupKey?: string;
  readonly addToHistory?: boolean;
}

export interface StepMutationObserver {
  beforePatch?(id: NodeId): void;
  beforeDirty?(id: NodeId): void;
  beforeStructureDirty?(id: NodeId): void;
}

import type { SemanticSelection } from './selection.js';

function defineSafe(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneValue(value: unknown, seen: Map<object, unknown> = new Map()): unknown {
  if (value === null || typeof value !== 'object') return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneValue(value[i], seen);
    }
    return out;
  }
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [k, v] of value) {
      out.set(cloneValue(k, seen), cloneValue(v, seen));
    }
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const v of value) out.add(cloneValue(v, seen));
    return out;
  }
  const structuredCloneFn = (
    globalThis as { structuredClone?: (value: unknown) => unknown }
  ).structuredClone;
  if (
    structuredCloneFn !== undefined &&
    (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
  ) {
    try {
      return structuredCloneFn(value);
    } catch {
      // fall through to plain object copy
    }
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    defineSafe(
      out,
      key,
      cloneValue((value as Record<string, unknown>)[key], seen),
    );
  }
  return out;
}

function cloneAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const seen = new Map<object, unknown>();
  for (const key of Object.keys(attrs)) {
    defineSafe(out, key, cloneValue(attrs[key], seen));
  }
  return out;
}

function cloneTrivia(trivia: TriviaEntry): TriviaEntry {
  const out: { leading?: string; trailing?: string; dangling?: string } = {};
  if (trivia.leading !== undefined) out.leading = trivia.leading;
  if (trivia.trailing !== undefined) out.trailing = trivia.trailing;
  if (trivia.dangling !== undefined) out.dangling = trivia.dangling;
  return out;
}

function copyPatchShallow(p: PatchNode, rev: number): PatchNode {
  const out: PatchNode = { rev };
  if (p.kind !== undefined) out.kind = p.kind;
  if (p.subKind !== undefined) out.subKind = p.subKind;
  if (p.flags !== undefined) out.flags = p.flags;
  if (p.typeExt !== undefined) out.typeExt = p.typeExt;
  if (p.parent !== undefined) out.parent = p.parent;
  if (p.children !== undefined) out.children = p.children;
  if (p.raw !== undefined) out.raw = p.raw;
  if (p.clearRaw !== undefined) out.clearRaw = p.clearRaw;
  if (p.keyId !== undefined) out.keyId = p.keyId;
  if (p.attrs !== undefined) out.attrs = p.attrs;
  if (p.trivia !== undefined) out.trivia = p.trivia;
  if (p.clearTrivia !== undefined) out.clearTrivia = p.clearTrivia;
  if (p.spanStart !== undefined) out.spanStart = p.spanStart;
  if (p.spanEnd !== undefined) out.spanEnd = p.spanEnd;
  if (p.deleted !== undefined) out.deleted = p.deleted;
  return out;
}

function updatePatch(
  reader: DocReader,
  id: NodeId,
  rev: number,
  observer: StepMutationObserver | undefined,
  mutate: (patch: PatchNode, previous: PatchNode | undefined) => void,
): PatchNode {
  observer?.beforePatch?.(id);
  const overlay = reader.overlay;
  const previous = overlay.patchedBits.isDirty(id)
    ? overlay.patches.get(id)
    : undefined;
  const patch = previous === undefined ? { rev } : copyPatchShallow(previous, rev);
  mutate(patch, previous);
  overlay.setPatch(id, patch);
  return patch;
}

function markDirty(
  reader: DocReader,
  id: NodeId,
  observer: StepMutationObserver | undefined,
): void {
  if (id < 0 || id === NONE_ID) return;
  observer?.beforeDirty?.(id);
  reader.overlay.dirty.markDirty(id);
}

function markStructureDirty(
  reader: DocReader,
  id: NodeId,
  observer: StepMutationObserver | undefined,
): void {
  if (id < 0 || id === NONE_ID) return;
  observer?.beforeStructureDirty?.(id);
  reader.overlay.structureDirty.markDirty(id);
}

function markDirtyChain(
  reader: DocReader,
  id: NodeId,
  observer: StepMutationObserver | undefined,
): void {
  let current = id;
  let guard = 0;
  while (current !== NONE_ID && current >= 0) {
    markDirty(reader, current, observer);
    const next = reader.parent(current);
    if (next === current) break;
    current = next;
    if (++guard > 1_000_000) break;
  }
}

function readChildrenArray(reader: DocReader, parentId: NodeId): NodeId[] {
  const out: NodeId[] = [];
  for (const child of reader.childrenOf(parentId)) out.push(child);
  return out;
}

function getWorkingChildren(
  reader: DocReader,
  working: Map<NodeId, NodeId[]>,
  parentId: NodeId,
): NodeId[] {
  let arr = working.get(parentId);
  if (arr === undefined) {
    arr = readChildrenArray(reader, parentId);
    working.set(parentId, arr);
  }
  return arr;
}

export function serializeSubtree(reader: DocReader, id: NodeId): SerializedSubtree {
  if (!reader.exists(id)) {
    throw new Error(`Cannot serialize missing node ${id}`);
  }
  const kind = reader.kind(id);
  const spanStart = reader.spanStart(id);
  const spanEnd = reader.spanEnd(id);
  const raw =
    reader.hasRawOverride(id) ||
    (spanStart === 0 && spanEnd === 0 && kind === NodeKind.Scalar)
      ? reader.rawText(id)
      : undefined;
  const keyId = reader.keyIdOf(id);
  const attrs = reader.attrsOf(id);
  const trivia = reader.triviaOf(id);
  const children: SerializedSubtree[] = [];
  for (const child of reader.childrenOf(id)) {
    children.push(serializeSubtree(reader, child));
  }

  const result: {
    -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
  } = {
    id,
    kind,
    subKind: reader.subKind(id),
    flags: reader.flags(id),
    typeExt: reader.typeExt(id),
    spanStart,
    spanEnd,
    children,
  };
  if (raw !== undefined) result.raw = raw;
  if (keyId !== NONE_ID) result.keyId = keyId;
  if (attrs !== undefined) result.attrs = cloneAttrs(attrs);
  if (trivia !== undefined) result.trivia = cloneTrivia(trivia);
  return result;
}

function materializeSubtree(
  reader: DocReader,
  sub: SerializedSubtree,
  parentId: NodeId,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  observer?.beforePatch?.(sub.id);
  const patch: PatchNode = {
    rev,
    kind: sub.kind,
    subKind: sub.subKind,
    flags: sub.flags & META_FLAGS_MASK,
    typeExt: sub.typeExt,
    parent: parentId,
    children: sub.children.map((child) => child.id),
    spanStart: sub.spanStart,
    spanEnd: sub.spanEnd,
    deleted: false,
  };
  if (sub.raw !== undefined) patch.raw = sub.raw;
  if (sub.keyId !== undefined) patch.keyId = sub.keyId;
  if (sub.attrs !== undefined) patch.attrs = cloneAttrs(sub.attrs);
  const normalizedTrivia = normalizeTriviaEntry(sub.trivia);
  if (normalizedTrivia !== undefined) {
    patch.trivia = cloneTrivia(normalizedTrivia);
    patch.clearTrivia = false;
    patch.flags = (patch.flags ?? 0) | FLAG_HAS_TRIVIA;
  } else if (reader.hasBaseTrivia(sub.id)) {
    patch.clearTrivia = true;
    patch.flags = (patch.flags ?? 0) & ~FLAG_HAS_TRIVIA;
  }
  reader.overlay.setPatch(sub.id, patch);
  reader.invalidateTextCache(sub.id);
  markDirty(reader, sub.id, observer);
  for (const child of sub.children) {
    materializeSubtree(reader, child, sub.id, rev, observer);
  }
}

function markSubtreeDeleted(
  reader: DocReader,
  id: NodeId,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  const childIds: NodeId[] = [];
  for (const child of reader.childrenOf(id)) childIds.push(child);
  updatePatch(reader, id, rev, observer, (patch) => {
    patch.deleted = true;
  });
  markDirty(reader, id, observer);
  for (const child of childIds) {
    markSubtreeDeleted(reader, child, rev, observer);
  }
}

function collectLiveSubtreeIds(reader: DocReader, root: NodeId, out: Set<NodeId>): void {
  const stack: NodeId[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    out.add(cur);
    for (const child of reader.childrenOf(cur)) stack.push(child);
  }
}

function validateSpliceState(reader: DocReader, step: SpliceChildrenStep): number {
  if (!reader.exists(step.parentId)) {
    throw new Error(`Splice parent ${step.parentId} does not exist`);
  }
  if ((reader.traits(step.parentId) & TraitBit.Container) === 0) {
    throw new Error(`Splice parent ${step.parentId} is not a container`);
  }
  const count = reader.childCount(step.parentId);
  if (!Number.isInteger(step.index) || step.index < 0 || step.index > count) {
    throw new Error(`Invalid splice index ${step.index}`);
  }
  if (
    !Number.isInteger(step.deleteCount) ||
    step.deleteCount < 0 ||
    step.index + step.deleteCount > count
  ) {
    throw new Error(`Invalid splice deleteCount ${step.deleteCount}`);
  }
  if (!Array.isArray(step.insert)) {
    throw new Error('Splice insert must be an array');
  }
  if (step.insert.length > 0) {
    const beingDeleted = new Set<NodeId>();
    for (let i = 0; i < step.deleteCount; i++) {
      const cid = reader.childAt(step.parentId, step.index + i);
      if (cid !== NONE_ID) collectLiveSubtreeIds(reader, cid, beingDeleted);
    }
    const seenInsert = new Set<NodeId>();
    const stack: SerializedSubtree[] = [...step.insert];
    while (stack.length > 0) {
      const sub = stack.pop()!;
      if (!Number.isInteger(sub.id) || sub.id < 0 || sub.id === NONE_ID) {
        throw new Error(`Invalid inserted NodeId ${sub.id}`);
      }
      if (seenInsert.has(sub.id)) {
        throw new Error(`Duplicate inserted NodeId ${sub.id}`);
      }
      seenInsert.add(sub.id);
      if (!beingDeleted.has(sub.id) && reader.exists(sub.id)) {
        throw new Error(`Inserted NodeId ${sub.id} already exists`);
      }
      for (const child of sub.children) stack.push(child);
    }
  }
  return count;
}

function applySpliceChildren(
  reader: DocReader,
  step: SpliceChildrenStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  validateSpliceState(reader, step);
  const current = readChildrenArray(reader, step.parentId);
  const removed = current.slice(step.index, step.index + step.deleteCount);
  const insertedIds = step.insert.map((sub) => sub.id);
  const nextChildren = [
    ...current.slice(0, step.index),
    ...insertedIds,
    ...current.slice(step.index + step.deleteCount),
  ];

  for (const removedId of removed) {
    markSubtreeDeleted(reader, removedId, rev, observer);
  }
  updatePatch(reader, step.parentId, rev, observer, (patch) => {
    patch.children = nextChildren;
    patch._cursor = 0;
    patch._indexMap = undefined;
  });
  for (const sub of step.insert) {
    materializeSubtree(reader, sub, step.parentId, rev, observer);
  }
  markDirtyChain(reader, step.parentId, observer);
  markStructureDirty(reader, step.parentId, observer);
}

function invertSpliceChildren(
  reader: DocReader,
  step: SpliceChildrenStep,
): SpliceChildrenStep {
  validateSpliceState(reader, step);
  const removed: SerializedSubtree[] = [];
  for (let i = 0; i < step.deleteCount; i++) {
    const childId = reader.childAt(step.parentId, step.index + i);
    if (childId === NONE_ID) {
      throw new Error(`Splice child missing at index ${step.index + i}`);
    }
    removed.push(serializeSubtree(reader, childId));
  }
  return {
    type: 'SpliceChildren',
    parentId: step.parentId,
    index: step.index,
    deleteCount: step.insert.length,
    insert: removed,
  };
}

function validateMove(reader: DocReader, step: MoveChildrenStep): number {
  if (!reader.exists(step.parentId)) {
    throw new Error(`Move parent ${step.parentId} does not exist`);
  }
  if ((reader.traits(step.parentId) & TraitBit.Container) === 0) {
    throw new Error(`Move parent ${step.parentId} is not a container`);
  }
  const len = reader.childCount(step.parentId);
  if (
    !Number.isInteger(step.fromIndex) ||
    step.fromIndex < 0 ||
    step.fromIndex > len
  ) {
    throw new Error(`Invalid move fromIndex ${step.fromIndex}`);
  }
  if (
    !Number.isInteger(step.count) ||
    step.count < 0 ||
    step.fromIndex + step.count > len
  ) {
    throw new Error(`Invalid move count ${step.count}`);
  }
  const remainingLen = len - step.count;
  if (
    !Number.isInteger(step.toIndex) ||
    step.toIndex < 0 ||
    step.toIndex > remainingLen
  ) {
    throw new Error(`Invalid move toIndex ${step.toIndex}`);
  }
  return len;
}

function applyMoveChildren(
  reader: DocReader,
  step: MoveChildrenStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  validateMove(reader, step);
  const original = readChildrenArray(reader, step.parentId);
  const moved = original.slice(step.fromIndex, step.fromIndex + step.count);
  const remaining = [
    ...original.slice(0, step.fromIndex),
    ...original.slice(step.fromIndex + step.count),
  ];
  const nextChildren = [
    ...remaining.slice(0, step.toIndex),
    ...moved,
    ...remaining.slice(step.toIndex),
  ];
  updatePatch(reader, step.parentId, rev, observer, (patch) => {
    patch.children = nextChildren;
    patch._cursor = 0;
    patch._indexMap = undefined;
  });
  markDirtyChain(reader, step.parentId, observer);
  markStructureDirty(reader, step.parentId, observer);
}

function invertMoveChildren(
  reader: DocReader,
  step: MoveChildrenStep,
): MoveChildrenStep {
  validateMove(reader, step);
  return {
    type: 'MoveChildren',
    parentId: step.parentId,
    fromIndex: step.toIndex,
    count: step.count,
    toIndex: step.fromIndex,
  };
}

function validateReparentForward(reader: DocReader, step: ReparentStep): void {
  const seen = new Set<NodeId>();
  for (const id of step.nodeIds) {
    if (seen.has(id)) throw new Error('Reparent nodeIds contains duplicates');
    seen.add(id);
  }
  for (const id of step.nodeIds) {
    if (!reader.exists(id)) throw new Error(`Reparent node ${id} does not exist`);
    if (id === reader.rootId) throw new Error('Cannot reparent the root node');
    if (reader.parent(id) === NONE_ID) {
      throw new Error('Cannot reparent a node without a parent');
    }
  }
  if (!reader.exists(step.newParentId)) {
    throw new Error(`Reparent target ${step.newParentId} does not exist`);
  }
  if ((reader.traits(step.newParentId) & TraitBit.Container) === 0) {
    throw new Error(`Reparent target ${step.newParentId} is not a container`);
  }
  for (const id of step.nodeIds) {
    let current = step.newParentId;
    while (current !== NONE_ID) {
      if (current === id) {
        throw new Error('Reparent would create a cycle');
      }
      const next = reader.parent(current);
      if (next === current) break;
      current = next;
    }
  }
}

function validateReparentRestore(reader: DocReader, step: ReparentStep): void {
  const nodeSet = new Set<NodeId>();
  for (const id of step.nodeIds) {
    if (nodeSet.has(id)) throw new Error('Reparent nodeIds contains duplicates');
    nodeSet.add(id);
    if (!reader.exists(id)) throw new Error(`Reparent node ${id} does not exist`);
    if (id === reader.rootId) throw new Error('Cannot reparent the root node');
    if (reader.parent(id) === NONE_ID) {
      throw new Error('Cannot reparent a node without a parent');
    }
  }
  const origins = step.restoreOrigins ?? [];
  const originSet = new Set<NodeId>();
  for (const origin of origins) {
    if (originSet.has(origin.nodeId)) {
      throw new Error('Reparent restoreOrigins contains duplicates');
    }
    originSet.add(origin.nodeId);
    if (!reader.exists(origin.nodeId)) {
      throw new Error(`Reparent origin node ${origin.nodeId} does not exist`);
    }
    if (!reader.exists(origin.oldParentId)) {
      throw new Error(
        `Reparent origin parent ${origin.oldParentId} does not exist`,
      );
    }
    if ((reader.traits(origin.oldParentId) & TraitBit.Container) === 0) {
      throw new Error(
        `Reparent origin parent ${origin.oldParentId} is not a container`,
      );
    }
    if (!Number.isInteger(origin.oldIndex) || origin.oldIndex < 0) {
      throw new Error(`Invalid reparent origin index ${origin.oldIndex}`);
    }
    let current = origin.oldParentId;
    while (current !== NONE_ID) {
      if (current === origin.nodeId) {
        throw new Error('Reparent would create a cycle');
      }
      const next = reader.parent(current);
      if (next === current) break;
      current = next;
    }
  }
  if (originSet.size !== nodeSet.size) {
    throw new Error('Reparent restoreOrigins must match nodeIds');
  }
  for (const id of nodeSet) {
    if (!originSet.has(id)) {
      throw new Error('Reparent restoreOrigins must match nodeIds');
    }
  }
}

function applyReparentForward(
  reader: DocReader,
  step: ReparentStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  validateReparentForward(reader, step);
  const working = new Map<NodeId, NodeId[]>();
  const oldParents = new Set<NodeId>();

  for (const id of step.nodeIds) {
    const oldParentId = reader.parent(id);
    const children = getWorkingChildren(reader, working, oldParentId);
    const oldIndex = children.indexOf(id);
    if (oldIndex < 0) throw new Error(`Reparent node ${id} not in parent`);
    children.splice(oldIndex, 1);
    oldParents.add(oldParentId);
  }

  const targetChildren = getWorkingChildren(reader, working, step.newParentId);
  if (
    !Number.isInteger(step.newIndex) ||
    step.newIndex < 0 ||
    step.newIndex > targetChildren.length
  ) {
    throw new Error(`Invalid reparent index ${step.newIndex}`);
  }
  targetChildren.splice(step.newIndex, 0, ...step.nodeIds);

  for (const [parentId, children] of working) {
    updatePatch(reader, parentId, rev, observer, (patch) => {
      patch.children = children.slice();
      patch._cursor = 0;
      patch._indexMap = undefined;
    });
  }
  for (const id of step.nodeIds) {
    updatePatch(reader, id, rev, observer, (patch) => {
      patch.parent = step.newParentId;
    });
  }

  const affectedParents = new Set<NodeId>(oldParents);
  affectedParents.add(step.newParentId);
  for (const parentId of affectedParents) {
    markStructureDirty(reader, parentId, observer);
    markDirtyChain(reader, parentId, observer);
  }
  for (const id of step.nodeIds) {
    markDirtyChain(reader, id, observer);
  }
}

function applyReparentRestore(
  reader: DocReader,
  step: ReparentStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  validateReparentRestore(reader, step);
  const origins = step.restoreOrigins ?? [];
  const working = new Map<NodeId, NodeId[]>();
  const currentParents = new Set<NodeId>();

  for (const id of step.nodeIds) {
    const currentParentId = reader.parent(id);
    const children = getWorkingChildren(reader, working, currentParentId);
    const idx = children.indexOf(id);
    if (idx < 0) throw new Error(`Reparent node ${id} not in parent`);
    children.splice(idx, 1);
    currentParents.add(currentParentId);
  }

  for (let i = origins.length - 1; i >= 0; i--) {
    const origin = origins[i]!;
    const children = getWorkingChildren(reader, working, origin.oldParentId);
    if (
      !Number.isInteger(origin.oldIndex) ||
      origin.oldIndex < 0 ||
      origin.oldIndex > children.length
    ) {
      throw new Error(`Invalid reparent origin index ${origin.oldIndex}`);
    }
    children.splice(origin.oldIndex, 0, origin.nodeId);
  }

  for (const [parentId, children] of working) {
    updatePatch(reader, parentId, rev, observer, (patch) => {
      patch.children = children.slice();
      patch._cursor = 0;
      patch._indexMap = undefined;
    });
  }
  for (const origin of origins) {
    updatePatch(reader, origin.nodeId, rev, observer, (patch) => {
      patch.parent = origin.oldParentId;
    });
  }

  const affectedParents = new Set<NodeId>(currentParents);
  for (const origin of origins) affectedParents.add(origin.oldParentId);
  for (const parentId of affectedParents) {
    markStructureDirty(reader, parentId, observer);
    markDirtyChain(reader, parentId, observer);
  }
  for (const id of step.nodeIds) {
    markDirtyChain(reader, id, observer);
  }
}

function invertReparent(reader: DocReader, step: ReparentStep): ReparentStep {
  if (step.restoreOrigins === undefined) {
    validateReparentForward(reader, step);
    const working = new Map<NodeId, NodeId[]>();
    const recorded: ReparentOrigin[] = [];
    for (const id of step.nodeIds) {
      const oldParentId = reader.parent(id);
      const children = getWorkingChildren(reader, working, oldParentId);
      const oldIndex = children.indexOf(id);
      if (oldIndex < 0) throw new Error(`Reparent node ${id} not in parent`);
      children.splice(oldIndex, 1);
      recorded.push({ nodeId: id, oldParentId, oldIndex });
    }
    const target = getWorkingChildren(reader, working, step.newParentId);
    if (
      !Number.isInteger(step.newIndex) ||
      step.newIndex < 0 ||
      step.newIndex > target.length
    ) {
      throw new Error(`Invalid reparent index ${step.newIndex}`);
    }
    return {
      type: 'Reparent',
      nodeIds: step.nodeIds.slice(),
      newParentId: step.newParentId,
      newIndex: 0,
      restoreOrigins: recorded,
    };
  }

  validateReparentRestore(reader, step);

  const nodeIds = step.nodeIds;
  let contiguous = nodeIds.length > 0;
  let curParentId: NodeId = NONE_ID;
  let curStartIdx = 0;
  if (contiguous) {
    curParentId = reader.parent(nodeIds[0]!);
    if (curParentId === NONE_ID) contiguous = false;
  }
  if (contiguous) {
    for (const id of nodeIds) {
      if (reader.parent(id) !== curParentId) {
        contiguous = false;
        break;
      }
    }
  }
  if (contiguous) {
    const children = readChildrenArray(reader, curParentId);
    curStartIdx = children.indexOf(nodeIds[0]!);
    if (curStartIdx < 0) {
      contiguous = false;
    } else {
      for (let i = 0; i < nodeIds.length; i++) {
        if (children[curStartIdx + i] !== nodeIds[i]) {
          contiguous = false;
          break;
        }
      }
    }
  }
  if (contiguous) {
    return {
      type: 'Reparent',
      nodeIds: nodeIds.slice(),
      newParentId: curParentId,
      newIndex: curStartIdx,
    };
  }

  const working = new Map<NodeId, NodeId[]>();
  const recorded: ReparentOrigin[] = [];
  for (const id of nodeIds) {
    const oldParentId = reader.parent(id);
    const children = getWorkingChildren(reader, working, oldParentId);
    const oldIndex = children.indexOf(id);
    if (oldIndex < 0) throw new Error(`Reparent node ${id} not in parent`);
    children.splice(oldIndex, 1);
    recorded.push({ nodeId: id, oldParentId, oldIndex });
  }
  return {
    type: 'Reparent',
    nodeIds: nodeIds.slice(),
    newParentId:
      nodeIds.length > 0 ? reader.parent(nodeIds[0]!) : step.newParentId,
    newIndex: 0,
    restoreOrigins: recorded,
  };
}

function applySetScalar(
  reader: DocReader,
  step: SetScalarStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetScalar node ${step.nodeId} does not exist`);
  }
  if (reader.kind(step.nodeId) !== NodeKind.Scalar) {
    throw new Error(`SetScalar node ${step.nodeId} is not a scalar`);
  }
  const isKey = (reader.flags(step.nodeId) & FLAG_IS_KEY) !== 0;
  updatePatch(reader, step.nodeId, rev, observer, (patch) => {
    if (step.clearRawOverride === true) {
      patch.raw = undefined;
      patch.clearRaw = true;
    } else {
      patch.raw = step.value;
      patch.clearRaw = undefined;
    }
    if (step.subKind !== undefined) {
      patch.subKind = step.subKind;
    }
    if (isKey) {
      patch.keyId = step.prevKeyId ?? reader.keys.intern(step.value);
    }
  });
  reader.invalidateTextCache(step.nodeId);
  markDirtyChain(reader, step.nodeId, observer);
}

function invertSetScalar(reader: DocReader, step: SetScalarStep): SetScalarStep {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetScalar node ${step.nodeId} does not exist`);
  }
  if (reader.kind(step.nodeId) !== NodeKind.Scalar) {
    throw new Error(`SetScalar node ${step.nodeId} is not a scalar`);
  }
  const prevRawText = reader.rawText(step.nodeId);
  const hadOverride = reader.hasRawOverride(step.nodeId);
  const hasBaseSpan = !(
    reader.spanStart(step.nodeId) === 0 && reader.spanEnd(step.nodeId) === 0
  );
  const prevSubKind = reader.subKind(step.nodeId) as ScalarSubKind;
  const isKey = (reader.flags(step.nodeId) & FLAG_IS_KEY) !== 0;
  const prevKeyId = isKey ? reader.keyIdOf(step.nodeId) : undefined;
  return {
    type: 'SetScalar',
    nodeId: step.nodeId,
    value: prevRawText,
    subKind: prevSubKind,
    clearRawOverride: !hadOverride && hasBaseSpan ? true : undefined,
    prevKeyId,
  };
}

function applySetAttr(
  reader: DocReader,
  step: SetAttrStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetAttr node ${step.nodeId} does not exist`);
  }
  if (step.key.length === 0) {
    throw new Error('SetAttr key must not be empty');
  }
  updatePatch(reader, step.nodeId, rev, observer, (patch) => {
    const prevAttrs = reader.attrsOf(step.nodeId);
    const next: Record<string, unknown> = {};
    if (prevAttrs !== undefined) {
      const seen = new Map<object, unknown>();
      for (const key of Object.keys(prevAttrs)) {
        defineSafe(next, key, cloneValue(prevAttrs[key], seen));
      }
    }
    if (step.value === undefined) {
      Reflect.deleteProperty(next, step.key);
    } else {
      defineSafe(next, step.key, cloneValue(step.value));
    }
    patch.attrs = Object.keys(next).length > 0 ? next : undefined;
  });
  markDirtyChain(reader, step.nodeId, observer);
}

function invertSetAttr(reader: DocReader, step: SetAttrStep): SetAttrStep {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetAttr node ${step.nodeId} does not exist`);
  }
  if (step.key.length === 0) {
    throw new Error('SetAttr key must not be empty');
  }
  const prevAttrs = reader.attrsOf(step.nodeId);
  const hasKey =
    prevAttrs !== undefined &&
    Object.prototype.hasOwnProperty.call(prevAttrs, step.key);
  const prevVal = hasKey ? cloneValue(prevAttrs[step.key]) : undefined;
  return {
    type: 'SetAttr',
    nodeId: step.nodeId,
    key: step.key,
    value: prevVal,
  };
}

function applySetTrivia(
  reader: DocReader,
  step: SetTriviaStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetTrivia node ${step.nodeId} does not exist`);
  }
  const normalized = normalizeTriviaEntry(step.trivia);
  const effectiveHasTrivia =
    step.clearTriviaOverride === true
      ? reader.hasBaseTrivia(step.nodeId)
      : normalized !== undefined;
  const currentFlags = reader.flags(step.nodeId);
  const nextFlags =
    step.prevFlags !== undefined
      ? step.prevFlags
      : effectiveHasTrivia
        ? currentFlags | FLAG_HAS_TRIVIA
        : currentFlags & ~FLAG_HAS_TRIVIA;
  updatePatch(reader, step.nodeId, rev, observer, (patch) => {
    if (step.clearTriviaOverride === true) {
      patch.trivia = undefined;
      patch.clearTrivia = undefined;
    } else if (normalized !== undefined) {
      patch.trivia = cloneTrivia(normalized);
      patch.clearTrivia = false;
    } else {
      patch.trivia = undefined;
      patch.clearTrivia = true;
    }
    patch.flags = nextFlags & META_FLAGS_MASK;
  });
  markDirtyChain(reader, step.nodeId, observer);
}

function invertSetTrivia(reader: DocReader, step: SetTriviaStep): SetTriviaStep {
  if (!reader.exists(step.nodeId)) {
    throw new Error(`SetTrivia node ${step.nodeId} does not exist`);
  }
  const prev = reader.triviaOf(step.nodeId);
  const prevFlags = reader.flags(step.nodeId);
  return {
    type: 'SetTrivia',
    nodeId: step.nodeId,
    trivia: prev === undefined ? undefined : cloneTrivia(prev),
    clearTriviaOverride: !reader.hasTriviaOverride(step.nodeId)
      ? true
      : undefined,
    prevFlags,
  };
}

function nextFreshNodeId(reader: DocReader): number {
  let max = getTapeNodeCount(reader.baseTape) - 1;
  if (reader.rootId > max && reader.rootId !== NONE_ID) max = reader.rootId;
  for (const id of reader.overlay.patches.keys()) {
    if (id > max) max = id;
  }
  return max + 1;
}

function collectMaxNewSpecId(
  specs: readonly NewNodeSpec[],
  maxRef: { value: number },
): void {
  for (const spec of specs) {
    if (spec === null || typeof spec !== 'object') {
      throw new Error('Invalid NewNodeSpec');
    }
    if (spec.id !== undefined && spec.id > maxRef.value) {
      maxRef.value = spec.id;
    }
    if (spec.children !== undefined) {
      collectMaxNewSpecId(spec.children, maxRef);
    }
  }
}

function newSpecToSerialized(
  reader: DocReader,
  spec: NewNodeSpec,
  nextIdRef: { value: number },
): SerializedSubtree {
  if (spec === null || typeof spec !== 'object') {
    throw new Error('Invalid NewNodeSpec');
  }
  if (typeof spec.kind !== 'number') {
    throw new Error('NewNodeSpec kind must be a number');
  }
  let id: NodeId;
  if (spec.id !== undefined) {
    if (!Number.isInteger(spec.id) || spec.id < 0 || spec.id === NONE_ID) {
      throw new Error(`Invalid NewNodeSpec NodeId ${spec.id}`);
    }
    id = spec.id;
  } else {
    id = nextIdRef.value++;
  }
  let flags = spec.flags ?? 0;
  let keyId = spec.keyId;
  if (spec.key !== undefined) {
    flags |= FLAG_IS_KEY;
    if (keyId === undefined) keyId = reader.keys.intern(spec.key);
  } else if (keyId !== undefined) {
    flags |= FLAG_IS_KEY;
  }
  let raw = spec.raw;
  if (raw === undefined && spec.key !== undefined) {
    raw = JSON.stringify(spec.key);
  }
  const result: {
    -readonly [K in keyof SerializedSubtree]: SerializedSubtree[K];
  } = {
    id,
    kind: spec.kind,
    subKind: spec.subKind ?? 0,
    flags,
    typeExt: spec.typeExt ?? 0,
    spanStart: spec.spanStart ?? 0,
    spanEnd: spec.spanEnd ?? 0,
    children: [],
  };
  if (raw !== undefined) result.raw = raw;
  if (keyId !== undefined) result.keyId = keyId;
  if (spec.attrs !== undefined) result.attrs = cloneAttrs(spec.attrs);
  if (spec.trivia !== undefined) {
    const normalized = normalizeTriviaEntry(spec.trivia);
    if (normalized !== undefined) result.trivia = cloneTrivia(normalized);
  }
  if (spec.children !== undefined) {
    result.children = spec.children.map((child) =>
      newSpecToSerialized(reader, child, nextIdRef),
    );
  }
  return result;
}

function serializedToNewSpec(sub: SerializedSubtree): NewNodeSpec {
  const out: {
    -readonly [K in keyof NewNodeSpec]: NewNodeSpec[K];
  } = {
    id: sub.id,
    kind: sub.kind,
    subKind: sub.subKind,
    flags: sub.flags,
    typeExt: sub.typeExt,
    spanStart: sub.spanStart,
    spanEnd: sub.spanEnd,
    children: sub.children.map(serializedToNewSpec),
  };
  if (sub.raw !== undefined) out.raw = sub.raw;
  if (sub.keyId !== undefined) out.keyId = sub.keyId;
  if (sub.attrs !== undefined) out.attrs = cloneAttrs(sub.attrs);
  if (sub.trivia !== undefined) out.trivia = cloneTrivia(sub.trivia);
  return out;
}

function applyReplaceRoot(
  reader: DocReader,
  step: ReplaceRootStep,
  rev: number,
  observer: StepMutationObserver | undefined,
): void {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    throw new Error('ReplaceRoot root does not exist');
  }
  if (typeof step.newKind !== 'number') {
    throw new Error('ReplaceRoot newKind must be a number');
  }
  if (step.insertChildren !== undefined && !Array.isArray(step.insertChildren)) {
    throw new Error('ReplaceRoot insertChildren must be an array');
  }
  const nextIdRef = { value: nextFreshNodeId(reader) };
  if (step.insertChildren !== undefined) {
    const maxExplicit = { value: -1 };
    collectMaxNewSpecId(step.insertChildren, maxExplicit);
    if (maxExplicit.value + 1 > nextIdRef.value) {
      nextIdRef.value = maxExplicit.value + 1;
    }
  }
  const serializedChildren = (step.insertChildren ?? []).map((spec) =>
    newSpecToSerialized(reader, spec, nextIdRef),
  );

  const oldChildIds = readChildrenArray(reader, rootId);
  for (const childId of oldChildIds) {
    markSubtreeDeleted(reader, childId, rev, observer);
  }
  const newChildIds = serializedChildren.map((sub) => sub.id);
  updatePatch(reader, rootId, rev, observer, (patch) => {
    patch.kind = step.newKind;
    patch.subKind = step.newSubKind ?? 0;
    if (step.newRaw !== undefined) {
      patch.raw = step.newRaw;
      patch.clearRaw = false;
    } else {
      patch.raw = undefined;
      patch.clearRaw = true;
    }
    patch.children = newChildIds;
    patch._cursor = 0;
    patch._indexMap = undefined;
  });
  for (const sub of serializedChildren) {
    materializeSubtree(reader, sub, rootId, rev, observer);
  }
  reader.invalidateTextCache(rootId);
  markDirtyChain(reader, rootId, observer);
  markStructureDirty(reader, rootId, observer);
}

function invertReplaceRoot(
  reader: DocReader,
  step: ReplaceRootStep,
): ReplaceRootStep {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    throw new Error('ReplaceRoot root does not exist');
  }
  const oldKind = reader.kind(rootId);
  const oldSubKind = reader.subKind(rootId);
  const oldRaw = reader.hasRawOverride(rootId)
    ? reader.rawText(rootId)
    : undefined;
  const oldChildren: NewNodeSpec[] = [];
  for (const childId of readChildrenArray(reader, rootId)) {
    oldChildren.push(serializedToNewSpec(serializeSubtree(reader, childId)));
  }
  return {
    type: 'ReplaceRoot',
    newKind: oldKind,
    newSubKind: oldSubKind,
    ...(oldRaw !== undefined ? { newRaw: oldRaw } : {}),
    insertChildren: oldChildren,
  };
}

export function applyStep(
  reader: DocReader,
  step: Step,
  rev = reader.rev + 1,
  observer?: StepMutationObserver,
): void {
  switch (step.type) {
    case 'SpliceChildren':
      applySpliceChildren(reader, step, rev, observer);
      return;
    case 'MoveChildren':
      applyMoveChildren(reader, step, rev, observer);
      return;
    case 'Reparent':
      if (step.restoreOrigins === undefined) {
        applyReparentForward(reader, step, rev, observer);
      } else {
        applyReparentRestore(reader, step, rev, observer);
      }
      return;
    case 'SetScalar':
      applySetScalar(reader, step, rev, observer);
      return;
    case 'SetAttr':
      applySetAttr(reader, step, rev, observer);
      return;
    case 'SetTrivia':
      applySetTrivia(reader, step, rev, observer);
      return;
    case 'ReplaceRoot':
      applyReplaceRoot(reader, step, rev, observer);
      return;
  }
}

export function invertStep(reader: DocReader, step: Step): Step {
  switch (step.type) {
    case 'SpliceChildren':
      return invertSpliceChildren(reader, step);
    case 'MoveChildren':
      return invertMoveChildren(reader, step);
    case 'Reparent':
      return invertReparent(reader, step);
    case 'SetScalar':
      return invertSetScalar(reader, step);
    case 'SetAttr':
      return invertSetAttr(reader, step);
    case 'SetTrivia':
      return invertSetTrivia(reader, step);
    case 'ReplaceRoot':
      return invertReplaceRoot(reader, step);
  }
}
