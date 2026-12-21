import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type SerializedSubtree,
  type Step,
} from '@typetree/core';
import {
  isJsonObject,
  mappingPairsOf,
} from '../contracts.js';

export interface LiveDuplicateKeyDiagnostic {
  readonly mappingId: NodeId;
  readonly keyId: NodeId;
  readonly firstKeyId: NodeId;
  readonly key: string;
  readonly spanStart: number;
  readonly spanEnd: number;
}

export class DuplicateKeyIndex {
  private readonly _store: DocStore | undefined;
  private _detach: (() => void) | undefined;
  private readonly _duplicateKeyIds = new Set<NodeId>();
  private readonly _mappingDiagnostics = new Map<
    NodeId,
    readonly LiveDuplicateKeyDiagnostic[]
  >();

  constructor(store?: DocStore) {
    this._store = store;
  }

  get store(): DocStore | undefined {
    return this._store;
  }

  private removeMapping(mappingId: NodeId): void {
    const existing = this._mappingDiagnostics.get(mappingId);
    if (existing === undefined) return;
    for (const diagnostic of existing) {
      this._duplicateKeyIds.delete(diagnostic.keyId);
    }
    this._mappingDiagnostics.delete(mappingId);
  }

  private scanMapping(reader: DocReader, mappingId: NodeId): void {
    this.removeMapping(mappingId);
    if (
      mappingId === NONE_ID ||
      !reader.exists(mappingId) ||
      !isJsonObject(reader, mappingId)
    ) {
      return;
    }

    const occurrences = new Map<string, NodeId[]>();
    for (const pair of mappingPairsOf(reader, mappingId)) {
      if (!reader.exists(pair.keyId)) continue;
      const list = occurrences.get(pair.key);
      if (list === undefined) {
        occurrences.set(pair.key, [pair.keyId]);
      } else {
        list.push(pair.keyId);
      }
    }

    const diagnostics: LiveDuplicateKeyDiagnostic[] = [];
    for (const [key, keyIds] of occurrences) {
      if (keyIds.length < 2) continue;
      const firstKeyId = keyIds[0]!;
      for (let i = 1; i < keyIds.length; i++) {
        const keyId = keyIds[i]!;
        this._duplicateKeyIds.add(keyId);
        diagnostics.push({
          mappingId,
          keyId,
          firstKeyId,
          key,
          spanStart: reader.spanStart(keyId),
          spanEnd: reader.spanEnd(keyId),
        });
      }
    }
    if (diagnostics.length > 0) {
      this._mappingDiagnostics.set(mappingId, diagnostics);
    }
  }

  private scanInsertedMappings(reader: DocReader, root: SerializedSubtree): void {
    const stack: SerializedSubtree[] = [root];
    while (stack.length > 0) {
      const sub = stack.pop()!;
      if (
        sub.kind === NodeKind.Mapping &&
        reader.exists(sub.id) &&
        isJsonObject(reader, sub.id)
      ) {
        this.scanMapping(reader, sub.id);
      }
      for (const child of sub.children) {
        stack.push(child);
      }
    }
  }

  private pruneMissingMappings(reader: DocReader): void {
    for (const mappingId of Array.from(this._mappingDiagnostics.keys())) {
      if (
        !reader.exists(mappingId) ||
        !isJsonObject(reader, mappingId)
      ) {
        this.removeMapping(mappingId);
      }
    }
  }

  rebuild(reader: DocReader): void {
    this.clear();
    if (reader.rootId === NONE_ID || !reader.exists(reader.rootId)) return;
    const stack: NodeId[] = [reader.rootId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (!reader.exists(id)) continue;
      if (isJsonObject(reader, id)) {
        this.scanMapping(reader, id);
      }
      for (const child of reader.childrenOf(id)) {
        stack.push(child);
      }
    }
  }

  updateMapping(reader: DocReader, mappingId: NodeId): void {
    this.scanMapping(reader, mappingId);
  }

  applyChange(reader: DocReader, steps: readonly Step[]): void {
    for (const step of steps) {
      switch (step.type) {
        case 'SetScalar': {
          const nodeId = step.nodeId;
          if (
            reader.exists(nodeId) &&
            (reader.flags(nodeId) & FLAG_IS_KEY) !== 0
          ) {
            const parent = reader.parent(nodeId);
            if (parent !== NONE_ID && isJsonObject(reader, parent)) {
              this.scanMapping(reader, parent);
            }
          }
          break;
        }
        case 'SpliceChildren': {
          if (
            reader.exists(step.parentId) &&
            isJsonObject(reader, step.parentId)
          ) {
            this.scanMapping(reader, step.parentId);
          }
          for (const sub of step.insert) {
            this.scanInsertedMappings(reader, sub);
          }
          break;
        }
        case 'MoveChildren': {
          if (
            reader.exists(step.parentId) &&
            isJsonObject(reader, step.parentId)
          ) {
            this.scanMapping(reader, step.parentId);
          }
          break;
        }
        case 'Reparent': {
          if (step.restoreOrigins === undefined) {
            this.rebuild(reader);
            return;
          }
          if (
            reader.exists(step.newParentId) &&
            isJsonObject(reader, step.newParentId)
          ) {
            this.scanMapping(reader, step.newParentId);
          }
          for (const origin of step.restoreOrigins) {
            if (
              reader.exists(origin.oldParentId) &&
              isJsonObject(reader, origin.oldParentId)
            ) {
              this.scanMapping(reader, origin.oldParentId);
            }
          }
          break;
        }
        case 'SetAttr':
        case 'SetTrivia':
          break;
      }
    }
    this.pruneMissingMappings(reader);
  }

  attach(store: DocStore): () => void {
    this._detach?.();
    this.rebuild(store.reader);
    const unsubscribe = store.subscribe((event) => {
      this.applyChange(store.reader, event.steps);
    });
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      if (this._detach === dispose) {
        this._detach = undefined;
      }
    };
    this._detach = dispose;
    return dispose;
  }

  isDuplicateKey(keyNodeId: NodeId): boolean {
    return this._duplicateKeyIds.has(keyNodeId);
  }

  hasDuplicatesInMapping(mappingId: NodeId): boolean {
    const diagnostics = this._mappingDiagnostics.get(mappingId);
    return diagnostics !== undefined && diagnostics.length > 0;
  }

  getDiagnostics(reader?: DocReader): readonly LiveDuplicateKeyDiagnostic[] {
    const out: LiveDuplicateKeyDiagnostic[] = [];
    for (const diagnostics of this._mappingDiagnostics.values()) {
      for (const diagnostic of diagnostics) {
        if (reader !== undefined) {
          if (
            !reader.exists(diagnostic.mappingId) ||
            !reader.exists(diagnostic.keyId)
          ) {
            continue;
          }
          out.push({
            ...diagnostic,
            spanStart: reader.spanStart(diagnostic.keyId),
            spanEnd: reader.spanEnd(diagnostic.keyId),
          });
        } else {
          out.push(diagnostic);
        }
      }
    }
    return out;
  }

  get duplicateKeyCount(): number {
    return this._duplicateKeyIds.size;
  }

  clear(): void {
    this._duplicateKeyIds.clear();
    this._mappingDiagnostics.clear();
  }
}
