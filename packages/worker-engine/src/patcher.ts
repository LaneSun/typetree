import {
  NONE_ID,
  NodeKind,
  TraitBit,
  type DocReader,
  type NodeId,
} from '@typetree/core';

export type DirtySubtreePrinter = (
  reader: DocReader,
  id: NodeId,
) => Uint8Array;

const sharedEncoder = new TextEncoder();

type PrintTask =
  | { readonly kind: 'node'; readonly id: NodeId }
  | { readonly kind: 'text'; readonly text: string };

/**
 * Default fallback printer used when the caller does not provide a codec-aware
 * printer. Scalars encode their current raw text as UTF-8; structural
 * containers produce a basic JSON-like representation from their live
 * children.
 */
export function defaultPrintDirtySubtree(
  reader: DocReader,
  id: NodeId,
): Uint8Array {
  if (!reader.exists(id)) return new Uint8Array(0);

  const firstTraits = reader.traits(id);
  if ((firstTraits & TraitBit.Container) === 0) {
    const trivia = reader.triviaOf(id);
    return sharedEncoder.encode(
      `${trivia?.leading ?? ''}${reader.rawText(id)}${trivia?.trailing ?? ''}`,
    );
  }

  const parts: string[] = [];
  const stack: PrintTask[] = [{ kind: 'node', id }];

  while (stack.length > 0) {
    const task = stack.pop()!;
    if (task.kind === 'text') {
      parts.push(task.text);
      continue;
    }

    const nodeId = task.id;
    if (!reader.exists(nodeId)) continue;

    const trivia = reader.triviaOf(nodeId);
    const traits = reader.traits(nodeId);
    if ((traits & TraitBit.Container) === 0) {
      parts.push(
        `${trivia?.leading ?? ''}${reader.rawText(nodeId)}${trivia?.trailing ?? ''}`,
      );
      continue;
    }

    const children: NodeId[] = [];
    for (const child of reader.childrenOf(nodeId)) {
      if (reader.exists(child)) children.push(child);
    }

    const nodeKind = reader.kind(nodeId);
    const isMapping = nodeKind === NodeKind.Mapping;
    const isConstruct = nodeKind === NodeKind.Construct;
    const open = isMapping || isConstruct ? '{' : '[';
    const close = isMapping || isConstruct ? '}' : ']';

    const contentTasks: PrintTask[] = [];
    if (isMapping) {
      const pairCount = Math.floor(children.length / 2);
      for (let pair = 0; pair < pairCount; pair++) {
        if (pair > 0) contentTasks.push({ kind: 'text', text: ', ' });
        const keyId = children[pair * 2]!;
        const valueId = children[pair * 2 + 1]!;
        const keyTrivia = reader.triviaOf(keyId);
        contentTasks.push({
          kind: 'text',
          text: `${keyTrivia?.leading ?? ''}${reader.rawText(keyId)}${keyTrivia?.trailing ?? ''}: `,
        });
        contentTasks.push({ kind: 'node', id: valueId });
      }
      if (children.length % 2 === 1) {
        if (pairCount > 0) contentTasks.push({ kind: 'text', text: ', ' });
        contentTasks.push({
          kind: 'node',
          id: children[children.length - 1]!,
        });
      }
    } else {
      for (let i = 0; i < children.length; i++) {
        if (i > 0) contentTasks.push({ kind: 'text', text: ', ' });
        contentTasks.push({ kind: 'node', id: children[i]! });
      }
    }

    parts.push(`${trivia?.leading ?? ''}${open}`);
    stack.push({ kind: 'text', text: `${close}${trivia?.trailing ?? ''}` });
    for (let i = contentTasks.length - 1; i >= 0; i--) {
      stack.push(contentTasks[i]!);
    }
  }

  return sharedEncoder.encode(parts.join(''));
}

function bytesStartWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.byteLength < prefix.byteLength) return false;
  for (let i = 0; i < prefix.byteLength; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function bytesEndWith(bytes: Uint8Array, suffix: Uint8Array): boolean {
  if (bytes.byteLength < suffix.byteLength) return false;
  const offset = bytes.byteLength - suffix.byteLength;
  for (let i = 0; i < suffix.byteLength; i++) {
    if (bytes[offset + i] !== suffix[i]) return false;
  }
  return true;
}

function emitPrintedWithTrivia(
  chunks: Uint8Array[],
  reader: DocReader,
  id: NodeId,
  printed: Uint8Array,
): void {
  if (!reader.hasTriviaOverride(id)) {
    if (printed.byteLength > 0) chunks.push(printed);
    return;
  }
  const trivia = reader.triviaOf(id);
  if (trivia === undefined) {
    if (printed.byteLength > 0) chunks.push(printed);
    return;
  }
  const leading = trivia.leading ?? '';
  const trailing = trivia.trailing ?? '';
  const leadingBytes =
    leading.length > 0 ? sharedEncoder.encode(leading) : null;
  const trailingBytes =
    trailing.length > 0 ? sharedEncoder.encode(trailing) : null;
  const alreadyLeading =
    leadingBytes !== null && bytesStartWith(printed, leadingBytes);
  const alreadyTrailing =
    trailingBytes !== null && bytesEndWith(printed, trailingBytes);
  if (leadingBytes !== null && !alreadyLeading) chunks.push(leadingBytes);
  if (printed.byteLength > 0) chunks.push(printed);
  if (trailingBytes !== null && !alreadyTrailing) chunks.push(trailingBytes);
}

type PatchTask =
  | { readonly kind: 'node'; readonly id: NodeId }
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array };

/**
 * Dirty-Span Byte Patcher.
 *
 * Clean subtrees are copied from the original source bytes with zero-copy
 * subarray slices. Dirty containers whose children and trivia were not
 * structurally modified are stitched in place, preserving all surrounding
 * comments, duplicate keys, delimiters and irregular whitespace byte-for-byte.
 */
export function patchDocumentBytes(
  reader: DocReader,
  printDirtySubtree: DirtySubtreePrinter = defaultPrintDirtySubtree,
): Uint8Array {
  const rootId = reader.rootId;
  if (rootId === NONE_ID || !reader.exists(rootId)) {
    return new Uint8Array(0);
  }

  const source = reader.sourceBytes;
  const hasRootTrivia = reader.hasTriviaOverride(rootId);
  if (!reader.isDirty(rootId) && !hasRootTrivia) {
    return source.slice();
  }

  const chunks: Uint8Array[] = [];
  const rootStart = reader.spanStart(rootId);
  const rootEnd = reader.spanEnd(rootId);
  const hasOuterTrivia =
    rootStart >= 0 &&
    rootEnd >= rootStart &&
    rootEnd <= source.length &&
    (rootEnd > 0 || source.length === 0);

  if (hasOuterTrivia && !hasRootTrivia) {
    chunks.push(source.subarray(0, rootStart));
  }

  const stack: PatchTask[] = [{ kind: 'node', id: rootId }];

  while (stack.length > 0) {
    const task = stack.pop()!;
    if (task.kind === 'bytes') {
      if (task.bytes.byteLength > 0) chunks.push(task.bytes);
      continue;
    }

    const id = task.id;
    const hasOverrideTrivia = reader.hasTriviaOverride(id);
    const trivia = hasOverrideTrivia ? reader.triviaOf(id) : undefined;
    if (!reader.isDirty(id) && !hasOverrideTrivia) {
      chunks.push(
        source.subarray(reader.spanStart(id), reader.spanEnd(id)),
      );
      continue;
    }

    let stitchable = false;
    let children: NodeId[] | null = null;
    let idStart = 0;
    let idEnd = 0;

    if (
      (reader.traits(id) & TraitBit.Container) !== 0 &&
      !reader.isStructureDirty(id)
    ) {
      idStart = reader.spanStart(id);
      idEnd = reader.spanEnd(id);
      if (idStart >= 0 && idEnd > idStart && idEnd <= source.length) {
        const kids: NodeId[] = [];
        for (const child of reader.childrenOf(id)) {
          kids.push(child);
        }
        if (kids.length > 0) {
          let prevEnd = idStart;
          let valid = true;
          for (const child of kids) {
            const cStart = reader.spanStart(child);
            const cEnd = reader.spanEnd(child);
            if (
              cStart === 0 &&
              cEnd === 0 &&
              reader.hasRawOverride(child)
            ) {
              valid = false;
              break;
            }
            if (cStart < prevEnd || cEnd < cStart || cEnd > idEnd) {
              valid = false;
              break;
            }
            prevEnd = cEnd;
          }
          if (valid) {
            stitchable = true;
            children = kids;
          }
        }
      }
    }

    if (stitchable && children !== null) {
      const kids = children;
      const count = kids.length;
      const firstChild = kids[0]!;
      const lastChild = kids[count - 1]!;
      const leadingTrivia =
        trivia?.leading !== undefined && trivia.leading.length > 0
          ? sharedEncoder.encode(trivia.leading)
          : null;
      const trailingTrivia =
        trivia?.trailing !== undefined && trivia.trailing.length > 0
          ? sharedEncoder.encode(trivia.trailing)
          : null;

      if (trailingTrivia !== null) {
        stack.push({ kind: 'bytes', bytes: trailingTrivia });
      }
      stack.push({
        kind: 'bytes',
        bytes: source.subarray(reader.spanEnd(lastChild), idEnd),
      });
      for (let m = count - 1; m >= 0; m--) {
        const child = kids[m]!;
        stack.push({ kind: 'node', id: child });
        if (m > 0) {
          const prevChild = kids[m - 1]!;
          stack.push({
            kind: 'bytes',
            bytes: source.subarray(
              reader.spanEnd(prevChild),
              reader.spanStart(child),
            ),
          });
        }
      }
      stack.push({
        kind: 'bytes',
        bytes: source.subarray(idStart, reader.spanStart(firstChild)),
      });
      if (leadingTrivia !== null) {
        stack.push({ kind: 'bytes', bytes: leadingTrivia });
      }
    } else {
      const printed = printDirtySubtree(reader, id);
      if (printDirtySubtree === defaultPrintDirtySubtree) {
        // defaultPrintDirtySubtree already emits reader.triviaOf() for the
        // node and every descendant it prints; avoid wrapping it twice.
        if (printed.byteLength > 0) chunks.push(printed);
      } else {
        // Custom printers return the node body only; patchDocumentBytes wraps
        // it with reader.triviaOf(id), detecting printers that already did.
        emitPrintedWithTrivia(chunks, reader, id, printed);
      }
    }
  }

  if (hasOuterTrivia && !hasRootTrivia) {
    chunks.push(source.subarray(rootEnd, source.length));
  }

  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.byteLength;
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
