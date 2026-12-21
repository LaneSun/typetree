import {
  FLAG_IS_KEY,
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type DocStore,
  type NodeId,
  type SerializedSubtree,
  type SetScalarStep,
  type SemanticSelection,
  type SpliceChildrenStep,
  type Transaction,
} from '@typetree/core';
import type {
  SchemaCompletionItem,
  SchemaFieldDescriptor,
  SchemaProvider,
} from '@typetree/plugin-sdk';

import {
  buildJsonSubtreeFromValue,
  childIdsOf,
  computeJsonPointer,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  stringifyJsonValueLossless,
  type EvaluatedJsonType,
  type JsonSchemaHint,
  type SchemaVariantInfo,
} from '../contracts.js';
import {
  escapeJsonPointerToken,
  JsonSchemaValidator,
  unescapeJsonPointerToken,
} from './validator.js';

type SchemaRecord = Record<string, unknown>;

const MAX_SKELETON_DEPTH = 6;
const MAX_REF_DEPTH = 32;
const MAX_CONDITION_DEPTH = 12;
const FORBIDDEN_SCHEMA_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const VALID_VIEW_HINTS = new Set(['block', 'table', 'matrix', 'raw']);
const VALID_WIDGET_HINTS = new Set([
  'enum',
  'color',
  'date-time',
  'url',
  'multiline',
  'slider',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isSchemaObject(value: unknown): value is SchemaRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defineSafe(target: SchemaRecord, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function copySchema(source: SchemaRecord): SchemaRecord {
  const out: SchemaRecord = {};
  for (const key of Object.keys(source)) {
    defineSafe(out, key, source[key]);
  }
  return out;
}

function copySchemaOmit(source: SchemaRecord, omitKey: string): SchemaRecord {
  const out: SchemaRecord = {};
  for (const key of Object.keys(source)) {
    if (key === omitKey) continue;
    defineSafe(out, key, source[key]);
  }
  return out;
}

const WIDGET_FORMATS = new Set([
  'color',
  'hex-color',
  'date-time',
  'date',
  'uri',
  'url',
]);
const SINGLE_SUBSCHEMA_KEYS = [
  'items',
  'additionalProperties',
  'additionalItems',
  'unevaluatedItems',
  'unevaluatedProperties',
  'contains',
  'propertyNames',
  'if',
  'then',
  'else',
  'not',
  'contentSchema',
] as const;
const ARRAY_SUBSCHEMA_KEYS = [
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
  'items',
] as const;
const DICT_SUBSCHEMA_KEYS = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'dependencies',
] as const;
const schemaHasWidgetsCache = new WeakMap<SchemaRecord, boolean>();

export function schemaHasWidgets(
  schema: Record<string, unknown> | null,
): boolean {
  if (schema === null || !isSchemaObject(schema)) return false;
  const cached = schemaHasWidgetsCache.get(schema);
  if (cached !== undefined) return cached;

  const visited = new Set<object>();
  const visit = (node: SchemaRecord): boolean => {
    if (visited.has(node)) return false;
    visited.add(node);

    const enumValues = node['enum'];
    if (Array.isArray(enumValues) && enumValues.length > 0) return true;

    const format = node['format'];
    if (typeof format === 'string' && WIDGET_FORMATS.has(format.toLowerCase())) {
      return true;
    }

    const hint = node['x-typetree'];
    const widget = isSchemaObject(hint) ? hint['widget'] : undefined;
    if (
      typeof widget === 'string' &&
      VALID_WIDGET_HINTS.has(widget)
    ) {
      return true;
    }

    const minimum = node['minimum'];
    const maximum = node['maximum'];
    if (
      typeof minimum === 'number' &&
      typeof maximum === 'number' &&
      Number.isFinite(minimum) &&
      Number.isFinite(maximum) &&
      maximum > minimum &&
      maximum - minimum <= 10_000
    ) {
      return true;
    }

    for (const key of SINGLE_SUBSCHEMA_KEYS) {
      const child = node[key];
      if (isSchemaObject(child) && visit(child)) return true;
    }
    for (const key of ARRAY_SUBSCHEMA_KEYS) {
      const value = node[key];
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        if (isSchemaObject(item) && visit(item)) return true;
      }
    }
    for (const key of DICT_SUBSCHEMA_KEYS) {
      const value = node[key];
      if (!isSchemaObject(value)) continue;
      for (const childKey of Object.keys(value)) {
        const child = value[childKey];
        if (isSchemaObject(child) && visit(child)) return true;
      }
    }

    return false;
  };

  const result = visit(schema);
  schemaHasWidgetsCache.set(schema, result);
  return result;
}

function deepEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (depth > 32) return false;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aRec = a as SchemaRecord;
    const bRec = b as SchemaRecord;
    const aKeys = Object.keys(aRec);
    const bKeys = Object.keys(bRec);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!hasOwn(bRec, key)) return false;
      if (!deepEqual(aRec[key], bRec[key], depth + 1)) return false;
    }
    return true;
  }
  return false;
}

function normalizeTypeList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') out.push(item);
  }
  return out;
}

function dedupeStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function inferTypeOfValue(value: unknown): string | undefined {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'boolean':
      return 'boolean';
    case 'string':
      return 'string';
    case 'number':
    case 'bigint':
      return 'number';
    case 'object':
      return 'object';
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// JSON Pointer resolution inside a schema document
// ---------------------------------------------------------------------------

export function resolveJsonPointerInSchema(
  rootSchema: SchemaRecord,
  ref: string,
): SchemaRecord | undefined {
  if (ref === '' || ref === '#') return rootSchema;
  if (!ref.startsWith('#/')) return undefined;

  const rawTokens = ref.slice(2).split('/');
  let current: unknown = rootSchema;

  for (const rawToken of rawTokens) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawToken);
    } catch {
      decoded = rawToken;
    }
    const token = unescapeJsonPointerToken(decoded);
    if (FORBIDDEN_SCHEMA_KEYS.has(token)) return undefined;

    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token)) return undefined;
      const index = Number(token);
      if (!Number.isSafeInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }

    if (!isSchemaObject(current)) return undefined;
    if (!hasOwn(current, token)) return undefined;
    current = current[token];
  }

  if (!isSchemaObject(current)) return undefined;
  return current;
}

function derefSchema(
  schema: SchemaRecord,
  rootSchema: SchemaRecord,
  visitedRefs: Set<string> = new Set(),
  maxDepth = MAX_REF_DEPTH,
): SchemaRecord {
  const ref = schema['$ref'];
  if (typeof ref !== 'string') return schema;

  if (maxDepth <= 0 || visitedRefs.has(ref)) {
    return copySchemaOmit(schema, '$ref');
  }

  const target = resolveJsonPointerInSchema(rootSchema, ref);
  if (target === undefined) return copySchemaOmit(schema, '$ref');

  visitedRefs.add(ref);
  let resolvedTarget: SchemaRecord;
  try {
    resolvedTarget = derefSchema(target, rootSchema, visitedRefs, maxDepth - 1);
  } finally {
    visitedRefs.delete(ref);
  }

  const out = copySchema(resolvedTarget);
  for (const key of Object.keys(schema)) {
    if (key === '$ref') continue;
    defineSafe(out, key, schema[key]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shallow allOf merging (never eagerly resolves child properties)
// ---------------------------------------------------------------------------

function mergePropertiesDict(
  previous: unknown,
  next: SchemaRecord,
): SchemaRecord {
  const merged = isSchemaObject(previous) ? copySchema(previous) : {};
  for (const key of Object.keys(next)) {
    if (hasOwn(merged, key)) {
      const existing = merged[key];
      defineSafe(merged, key, { allOf: [existing, next[key]] });
    } else {
      defineSafe(merged, key, next[key]);
    }
  }
  return merged;
}

function mergeSchemaKeywords(target: SchemaRecord, source: SchemaRecord): void {
  for (const key of Object.keys(source)) {
    const nextValue = source[key];
    switch (key) {
      case 'allOf': {
        if (!Array.isArray(nextValue)) break;
        const prev = target['allOf'];
        if (Array.isArray(prev)) {
          defineSafe(target, 'allOf', [...prev, ...nextValue]);
        } else {
          defineSafe(target, 'allOf', nextValue.slice());
        }
        break;
      }
      case 'properties':
      case 'patternProperties': {
        if (!isSchemaObject(nextValue)) {
          if (!hasOwn(target, key)) defineSafe(target, key, nextValue);
          break;
        }
        defineSafe(target, key, mergePropertiesDict(target[key], nextValue));
        break;
      }
      case 'required': {
        if (!Array.isArray(nextValue)) {
          if (!hasOwn(target, key)) defineSafe(target, key, nextValue);
          break;
        }
        const prev = Array.isArray(target[key])
          ? (target[key] as unknown[])
          : [];
        const merged: string[] = [];
        const seen = new Set<string>();
        for (const item of [...prev, ...nextValue]) {
          if (typeof item !== 'string' || seen.has(item)) continue;
          seen.add(item);
          merged.push(item);
        }
        defineSafe(target, key, merged);
        break;
      }
      case 'type': {
        if (nextValue === undefined) break;
        if (!hasOwn(target, key) || target[key] === undefined) {
          defineSafe(target, key, nextValue);
          break;
        }
        const prevTypes = normalizeTypeList(target[key]);
        const nextTypes = normalizeTypeList(nextValue);
        if (prevTypes.length === 0 || nextTypes.length === 0) {
          defineSafe(target, key, nextValue);
          break;
        }
        const intersection = prevTypes.filter((type) =>
          nextTypes.includes(type),
        );
        if (intersection.length === 0) {
          defineSafe(target, key, nextValue);
        } else {
          defineSafe(
            target,
            key,
            intersection.length === 1 ? intersection[0]! : intersection,
          );
        }
        break;
      }
      case 'enum': {
        if (!Array.isArray(nextValue)) {
          if (!hasOwn(target, key)) defineSafe(target, key, nextValue);
          break;
        }
        const prev = target[key];
        if (!Array.isArray(prev)) {
          defineSafe(target, key, nextValue.slice());
          break;
        }
        const intersection = prev.filter((value) =>
          nextValue.some((candidate) => deepEqual(value, candidate)),
        );
        defineSafe(target, key, intersection);
        break;
      }
      case 'minimum': {
        if (typeof nextValue === 'number') {
          const prev = target[key];
          defineSafe(
            target,
            key,
            typeof prev === 'number' ? Math.max(prev, nextValue) : nextValue,
          );
        } else if (!hasOwn(target, key)) {
          defineSafe(target, key, nextValue);
        }
        break;
      }
      case 'maximum': {
        if (typeof nextValue === 'number') {
          const prev = target[key];
          defineSafe(
            target,
            key,
            typeof prev === 'number' ? Math.min(prev, nextValue) : nextValue,
          );
        } else if (!hasOwn(target, key)) {
          defineSafe(target, key, nextValue);
        }
        break;
      }
      case 'items':
      case 'additionalProperties': {
        if (!hasOwn(target, key)) {
          defineSafe(target, key, nextValue);
          break;
        }
        const prev = target[key];
        if (isSchemaObject(prev) && isSchemaObject(nextValue)) {
          defineSafe(target, key, { allOf: [prev, nextValue] });
        } else {
          defineSafe(target, key, nextValue);
        }
        break;
      }
      case 'x-typetree': {
        if (isSchemaObject(nextValue) && isSchemaObject(target[key])) {
          const mergedHint = copySchema(target[key] as SchemaRecord);
          for (const hintKey of Object.keys(nextValue)) {
            if (nextValue[hintKey] !== undefined) {
              defineSafe(mergedHint, hintKey, nextValue[hintKey]);
            }
          }
          defineSafe(target, key, mergedHint);
        } else if (nextValue !== undefined) {
          defineSafe(target, key, nextValue);
        }
        break;
      }
      case 'title':
      case 'description':
      case 'format':
      case 'pattern':
      case 'const':
      case 'default':
      case 'examples':
      case 'prefixItems':
      case 'oneOf':
      case 'anyOf':
      case 'if':
      case 'then':
      case 'else': {
        if (nextValue !== undefined) defineSafe(target, key, nextValue);
        break;
      }
      default: {
        if (nextValue !== undefined) defineSafe(target, key, nextValue);
        break;
      }
    }
  }
}

function mergeAllOfShallow(
  schema: SchemaRecord,
  rootSchema: SchemaRecord,
  visitedRefs: Set<string> = new Set(),
  depth = 0,
): SchemaRecord {
  const ref = schema['$ref'];
  const nextVisited = new Set(visitedRefs);
  if (typeof ref === 'string') {
    if (nextVisited.has(ref)) {
      return copySchemaOmit(schema, '$ref');
    }
    nextVisited.add(ref);
  }
  const resolved = derefSchema(schema, rootSchema, visitedRefs);
  const allOf = resolved['allOf'];
  if (!Array.isArray(allOf) || allOf.length === 0 || depth > MAX_REF_DEPTH) {
    return resolved;
  }

  const out = copySchemaOmit(resolved, 'allOf');
  for (const rawBranch of allOf) {
    if (!isSchemaObject(rawBranch)) continue;
    const branch = mergeAllOfShallow(
      rawBranch,
      rootSchema,
      new Set(nextVisited),
      depth + 1,
    );
    mergeSchemaKeywords(out, branch);
  }
  return out;
}

function mergeSchemaOver(base: SchemaRecord, overlay: SchemaRecord): SchemaRecord {
  const out = copySchema(base);
  mergeSchemaKeywords(out, overlay);
  return out;
}

// ---------------------------------------------------------------------------
// Lightweight value/schema condition matching (zero AJV overhead)
// ---------------------------------------------------------------------------

function matchesJsonType(value: unknown, typeName: string): boolean {
  switch (typeName) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && !Number.isNaN(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isSchemaObject(value);
    default:
      return true;
  }
}

function matchesConditionType(value: unknown, typeValue: unknown): boolean {
  if (typeof typeValue === 'string') {
    return matchesJsonType(value, typeValue);
  }
  if (Array.isArray(typeValue)) {
    const types = normalizeTypeList(typeValue);
    if (types.length === 0) return true;
    return types.some((typeName) => matchesJsonType(value, typeName));
  }
  return true;
}

function matchesSchemaCondition(
  value: unknown,
  condSchema: SchemaRecord,
  rootSchema: SchemaRecord,
  depth = 0,
): boolean {
  if (depth > MAX_CONDITION_DEPTH) return true;
  if (!isSchemaObject(condSchema)) return true;

  const schema = derefSchema(condSchema, rootSchema, new Set());

  if (hasOwn(schema, 'const') && !deepEqual(value, schema['const'])) {
    return false;
  }

  const enumValues = schema['enum'];
  if (Array.isArray(enumValues)) {
    if (!enumValues.some((candidate) => deepEqual(value, candidate))) {
      return false;
    }
  }

  if (hasOwn(schema, 'type')) {
    if (!matchesConditionType(value, schema['type'])) return false;
  }

  const required = schema['required'];
  if (Array.isArray(required)) {
    if (!isSchemaObject(value)) return false;
    for (const key of required) {
      if (typeof key !== 'string' || !hasOwn(value, key)) return false;
    }
  }

  const properties = schema['properties'];
  if (isSchemaObject(properties) && isSchemaObject(value)) {
    for (const key of Object.keys(properties)) {
      if (!hasOwn(value, key)) continue;
      const propSchema = properties[key];
      if (!isSchemaObject(propSchema)) continue;
      if (
        !matchesSchemaCondition(value[key], propSchema, rootSchema, depth + 1)
      ) {
        return false;
      }
    }
  }

  if (isSchemaObject(value) && schema['additionalProperties'] === false) {
    const props = schema['properties'];
    const patterns = schema['patternProperties'];
    const propObj = isSchemaObject(props) ? props : undefined;
    const patternObj = isSchemaObject(patterns) ? patterns : undefined;
    for (const key of Object.keys(value)) {
      if (propObj !== undefined && hasOwn(propObj, key)) continue;
      let matched = false;
      if (patternObj !== undefined) {
        for (const pattern of Object.keys(patternObj)) {
          try {
            if (new RegExp(pattern).test(key)) {
              matched = true;
              break;
            }
          } catch {
            // Invalid patterns are ignored during lightweight matching.
          }
        }
      }
      if (!matched) return false;
    }
  }

  if (Array.isArray(value)) {
    const minItems = schema['minItems'];
    if (typeof minItems === 'number' && value.length < minItems) {
      return false;
    }
    const maxItems = schema['maxItems'];
    if (typeof maxItems === 'number' && value.length > maxItems) {
      return false;
    }
  }

  if (typeof value === 'number') {
    if (
      typeof schema['minimum'] === 'number' &&
      value < (schema['minimum'] as number)
    ) {
      return false;
    }
    if (
      typeof schema['maximum'] === 'number' &&
      value > (schema['maximum'] as number)
    ) {
      return false;
    }
    if (
      typeof schema['exclusiveMinimum'] === 'number' &&
      value <= (schema['exclusiveMinimum'] as number)
    ) {
      return false;
    }
    if (
      typeof schema['exclusiveMaximum'] === 'number' &&
      value >= (schema['exclusiveMaximum'] as number)
    ) {
      return false;
    }
  }

  if (typeof value === 'string') {
    const length = Array.from(value).length;
    if (
      typeof schema['minLength'] === 'number' &&
      length < (schema['minLength'] as number)
    ) {
      return false;
    }
    if (
      typeof schema['maxLength'] === 'number' &&
      length > (schema['maxLength'] as number)
    ) {
      return false;
    }
    if (typeof schema['pattern'] === 'string') {
      try {
        if (!new RegExp(schema['pattern']).test(value)) return false;
      } catch {
        // Invalid patterns are ignored during lightweight matching.
      }
    }
  }

  const allOf = schema['allOf'];
  if (Array.isArray(allOf)) {
    for (const branch of allOf) {
      if (!isSchemaObject(branch)) continue;
      if (!matchesSchemaCondition(value, branch, rootSchema, depth + 1)) {
        return false;
      }
    }
  }

  const anyOf = schema['anyOf'];
  if (Array.isArray(anyOf)) {
    let matched = false;
    for (const branch of anyOf) {
      if (
        isSchemaObject(branch) &&
        matchesSchemaCondition(value, branch, rootSchema, depth + 1)
      ) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }

  const oneOf = schema['oneOf'];
  if (Array.isArray(oneOf)) {
    let count = 0;
    for (const branch of oneOf) {
      if (
        isSchemaObject(branch) &&
        matchesSchemaCondition(value, branch, rootSchema, depth + 1)
      ) {
        count += 1;
        if (count > 1) return false;
      }
    }
    if (count !== 1) return false;
  }

  if (isSchemaObject(schema['not'])) {
    if (matchesSchemaCondition(value, schema['not'], rootSchema, depth + 1)) {
      return false;
    }
  }

  if (isSchemaObject(schema['if'])) {
    const condition = matchesSchemaCondition(
      value,
      schema['if'],
      rootSchema,
      depth + 1,
    );
    const branch = condition ? schema['then'] : schema['else'];
    if (
      isSchemaObject(branch) &&
      !matchesSchemaCondition(value, branch, rootSchema, depth + 1)
    ) {
      return false;
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Conditional / variant selection
// ---------------------------------------------------------------------------

interface ConditionalVariantResult {
  readonly schema: SchemaRecord;
  readonly oneOf?: readonly SchemaRecord[];
  readonly anyOf?: readonly SchemaRecord[];
}

function needsConditionalOrVariant(schema: SchemaRecord): boolean {
  return (
    isSchemaObject(schema['if']) ||
    Array.isArray(schema['oneOf']) ||
    Array.isArray(schema['anyOf'])
  );
}

function collectRawVariants(
  raw: unknown,
  rootSchema: SchemaRecord,
): readonly SchemaRecord[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SchemaRecord[] = [];
  for (const branch of raw) {
    if (!isSchemaObject(branch)) continue;
    out.push(mergeAllOfShallow(branch, rootSchema, new Set()));
  }
  return out;
}

function scoreVariant(
  branch: SchemaRecord,
  value: unknown,
  rootSchema: SchemaRecord,
  nextPropertyKey: string | undefined,
): number {
  let score = 0;

  if (matchesSchemaCondition(value, branch, rootSchema)) score += 1000;

  const valueObj = isSchemaObject(value) ? value : undefined;
  const properties = isSchemaObject(branch['properties'])
    ? (branch['properties'] as SchemaRecord)
    : undefined;

  if (properties !== undefined) {
    for (const key of Object.keys(properties)) {
      const propRaw = properties[key];
      if (!isSchemaObject(propRaw)) continue;
      const propSchema = mergeAllOfShallow(propRaw, rootSchema, new Set());
      const hasConst = hasOwn(propSchema, 'const');
      const enumArr = Array.isArray(propSchema['enum'])
        ? (propSchema['enum'] as unknown[])
        : undefined;
      const hasSingleEnum = enumArr !== undefined && enumArr.length === 1;
      if (!hasConst && !hasSingleEnum) continue;
      const expected = hasConst ? propSchema['const'] : enumArr![0];
      const matched =
        valueObj !== undefined &&
        hasOwn(valueObj, key) &&
        deepEqual(valueObj[key], expected);
      score += matched ? 500 : -250;
    }
  }

  if (hasOwn(branch, 'type') && branch['type'] !== undefined) {
    score += matchesConditionType(value, branch['type']) ? 100 : -100;
  }

  if (Array.isArray(branch['required'])) {
    for (const key of branch['required']) {
      if (typeof key !== 'string') continue;
      const present = valueObj !== undefined && hasOwn(valueObj, key);
      score += present ? 20 : -15;
    }
  }

  if (properties !== undefined && valueObj !== undefined) {
    for (const key of Object.keys(properties)) {
      if (hasOwn(valueObj, key)) score += 10;
    }
  }

  if (
    nextPropertyKey !== undefined &&
    properties !== undefined &&
    hasOwn(properties, nextPropertyKey)
  ) {
    score += 50;
  }

  return score;
}

function selectBestVariant(
  branches: readonly SchemaRecord[],
  value: unknown,
  rootSchema: SchemaRecord,
  nextPropertyKey: string | undefined,
): SchemaRecord | undefined {
  let best: SchemaRecord | undefined;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const branch of branches) {
    const score = scoreVariant(branch, value, rootSchema, nextPropertyKey);
    if (score > bestScore) {
      bestScore = score;
      best = branch;
    }
  }
  if (best === undefined || bestScore <= -50) return undefined;
  return best;
}

function applyConditionalAndVariants(
  resolved: SchemaRecord,
  rootSchema: SchemaRecord,
  value: unknown,
  hasValue: boolean,
  nextPropertyKey?: string,
): ConditionalVariantResult {
  let active = copySchema(resolved);

  if (hasValue) {
    const ifSchema = active['if'];
    if (isSchemaObject(ifSchema)) {
      const conditionPasses = matchesSchemaCondition(
        value,
        ifSchema,
        rootSchema,
      );
      const branchRaw = conditionPasses ? active['then'] : active['else'];
      if (isSchemaObject(branchRaw)) {
        const branch = mergeAllOfShallow(branchRaw, rootSchema, new Set());
        active = mergeSchemaOver(active, branch);
      }
    }
  }

  const rawOneOf = collectRawVariants(active['oneOf'], rootSchema);
  const rawAnyOf = collectRawVariants(active['anyOf'], rootSchema);

  if (hasValue) {
    if (rawOneOf !== undefined && rawOneOf.length > 0) {
      const selected = selectBestVariant(
        rawOneOf,
        value,
        rootSchema,
        nextPropertyKey,
      );
      if (selected !== undefined) {
        active = mergeSchemaOver(active, selected);
      }
    }
    if (rawAnyOf !== undefined && rawAnyOf.length > 0) {
      const selected = selectBestVariant(
        rawAnyOf,
        value,
        rootSchema,
        nextPropertyKey,
      );
      if (selected !== undefined) {
        active = mergeSchemaOver(active, selected);
      }
    }
  }

  const result: {
    schema: SchemaRecord;
    oneOf?: readonly SchemaRecord[];
    anyOf?: readonly SchemaRecord[];
  } = { schema: active };
  if (rawOneOf !== undefined) result.oneOf = rawOneOf;
  if (rawAnyOf !== undefined) result.anyOf = rawAnyOf;
  return result;
}

// ---------------------------------------------------------------------------
// Lazy root-to-leaf schema resolution
// ---------------------------------------------------------------------------

function materializeNodeForMatching(
  reader: DocReader,
  nodeId: NodeId,
): unknown {
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
    const parentId = reader.parent(nodeId);
    if (parentId !== NONE_ID && isJsonObject(reader, parentId)) {
      const pair = mappingPairsOf(reader, parentId).find(
        (candidate) => candidate.keyId === nodeId,
      );
      if (pair !== undefined) {
        return materializeJsonValue(reader, pair.valueId);
      }
    }
  }
  return materializeJsonValue(reader, nodeId);
}

function selectPropertySchema(
  schema: SchemaRecord,
  key: string,
): SchemaRecord | null {
  const matches: SchemaRecord[] = [];

  const properties = schema['properties'];
  if (isSchemaObject(properties) && hasOwn(properties, key)) {
    const own = properties[key];
    if (isSchemaObject(own)) matches.push(own);
    else if (own === false) return null;
  }

  const patternProperties = schema['patternProperties'];
  if (isSchemaObject(patternProperties)) {
    for (const pattern of Object.keys(patternProperties)) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch {
        continue;
      }
      if (!regex.test(key)) continue;
      const candidate = patternProperties[pattern];
      if (isSchemaObject(candidate)) matches.push(candidate);
      else if (candidate === false) return null;
    }
  }

  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) return { allOf: matches };

  const additional = schema['additionalProperties'];
  if (isSchemaObject(additional)) return additional;
  if (additional === false) return null;
  return null;
}

function selectArrayItemSchema(
  schema: SchemaRecord,
  index: number,
): SchemaRecord | null {
  const prefixItems = schema['prefixItems'];
  if (Array.isArray(prefixItems) && index >= 0 && index < prefixItems.length) {
    const prefixItem = prefixItems[index];
    if (isSchemaObject(prefixItem)) return prefixItem;
    if (prefixItem === false) return null;
  }

  const items = schema['items'];
  if (Array.isArray(items)) {
    if (index >= 0 && index < items.length) {
      const tupleItem = items[index];
      if (isSchemaObject(tupleItem)) return tupleItem;
      if (tupleItem === false) return null;
    }
    const additionalItems = schema['additionalItems'];
    if (isSchemaObject(additionalItems)) return additionalItems;
    if (additionalItems === false) return null;
    return null;
  }

  if (isSchemaObject(items)) return items;
  if (items === false) return null;
  return null;
}

function walkSchemaNode(
  reader: DocReader,
  rootSchema: SchemaRecord,
  nodeId: NodeId,
  applyValueConditions: boolean,
  targetNextPropertyKey?: string,
): ConditionalVariantResult | null {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;

  const chain: NodeId[] = [];
  let cur = nodeId;
  let guard = 0;
  let reachedRoot = false;
  while (cur !== NONE_ID && guard < 100_000) {
    guard += 1;
    chain.push(cur);
    if (cur === reader.rootId) {
      reachedRoot = true;
      break;
    }
    const parentId = reader.parent(cur);
    if (parentId === NONE_ID || parentId === cur) break;
    cur = parentId;
  }
  if (!reachedRoot) return null;
  chain.reverse();

  let current: SchemaRecord = rootSchema;

  for (let hop = 0; hop < chain.length - 1; hop += 1) {
    const parentId = chain[hop]!;
    const childId = chain[hop + 1]!;
    let active = mergeAllOfShallow(current, rootSchema, new Set());

    if (isJsonObject(reader, parentId)) {
      const pair = mappingPairsOf(reader, parentId).find(
        (candidate) =>
          candidate.valueId === childId || candidate.keyId === childId,
      );
      if (pair === undefined) return null;
      const key = pair.key;
      if (applyValueConditions && needsConditionalOrVariant(active)) {
        const value = materializeNodeForMatching(reader, parentId);
        active = applyConditionalAndVariants(
          active,
          rootSchema,
          value,
          true,
          key,
        ).schema;
      }
      const childSchema = selectPropertySchema(active, key);
      if (childSchema === null) return null;
      current = childSchema;
    } else if (isJsonArray(reader, parentId)) {
      const children = childIdsOf(reader, parentId);
      const index = children.indexOf(childId);
      if (index < 0) return null;
      if (applyValueConditions && needsConditionalOrVariant(active)) {
        const value = materializeNodeForMatching(reader, parentId);
        active = applyConditionalAndVariants(
          active,
          rootSchema,
          value,
          true,
          undefined,
        ).schema;
      }
      const childSchema = selectArrayItemSchema(active, index);
      if (childSchema === null) return null;
      current = childSchema;
    } else {
      return null;
    }
  }

  const targetBase = mergeAllOfShallow(current, rootSchema, new Set());
  if (applyValueConditions && needsConditionalOrVariant(targetBase)) {
    const value = materializeNodeForMatching(reader, nodeId);
    return applyConditionalAndVariants(
      targetBase,
      rootSchema,
      value,
      true,
      targetNextPropertyKey,
    );
  }
  return { schema: targetBase };
}

interface MappingIndex {
  readonly childToKey: Map<NodeId, string>;
  readonly keyIdToValueId: Map<NodeId, NodeId>;
}

export interface SchemaResolutionCache {
  readonly rootSchema: Record<string, unknown>;
  resolveAtNode(reader: DocReader, nodeId: NodeId): EvaluatedJsonType | null;
  clear(): void;
}

export function createSchemaResolutionCache(
  rootSchema: Record<string, unknown>,
): SchemaResolutionCache {
  let cachedReader: DocReader | null = null;
  let cachedRev = -1;

  const mergeCache = new WeakMap<SchemaRecord, SchemaRecord>();
  const evaluatedCache = new Map<NodeId, EvaluatedJsonType | null>();
  const rawSchemaByNode = new Map<NodeId, SchemaRecord | null>();
  const pointerCache = new Map<NodeId, string>();
  const mappingIndexCache = new Map<NodeId, MappingIndex>();
  const arrayIndexCache = new Map<NodeId, Map<NodeId, number>>();
  const materializedCache = new Map<NodeId, unknown>();
  const parentVariantCache = new Map<string, SchemaRecord>();

  const clear = (): void => {
    evaluatedCache.clear();
    rawSchemaByNode.clear();
    pointerCache.clear();
    mappingIndexCache.clear();
    arrayIndexCache.clear();
    materializedCache.clear();
    parentVariantCache.clear();
  };

  const mergeAllOfCached = (schema: SchemaRecord): SchemaRecord => {
    const cached = mergeCache.get(schema);
    if (cached !== undefined) return cached;
    const merged = mergeAllOfShallow(schema, rootSchema, new Set());
    mergeCache.set(schema, merged);
    return merged;
  };

  const getMappingIndex = (reader: DocReader, parentId: NodeId): MappingIndex => {
    const existing = mappingIndexCache.get(parentId);
    if (existing !== undefined) return existing;
    const childToKey = new Map<NodeId, string>();
    const keyIdToValueId = new Map<NodeId, NodeId>();
    for (const pair of mappingPairsOf(reader, parentId)) {
      childToKey.set(pair.valueId, pair.key);
      childToKey.set(pair.keyId, pair.key);
      keyIdToValueId.set(pair.keyId, pair.valueId);
    }
    const index: MappingIndex = { childToKey, keyIdToValueId };
    mappingIndexCache.set(parentId, index);
    return index;
  };

  const getArrayIndex = (
    reader: DocReader,
    parentId: NodeId,
  ): Map<NodeId, number> => {
    const existing = arrayIndexCache.get(parentId);
    if (existing !== undefined) return existing;
    const indexMap = new Map<NodeId, number>();
    const children = childIdsOf(reader, parentId);
    for (let i = 0; i < children.length; i += 1) {
      const childId = children[i];
      if (childId !== undefined) indexMap.set(childId, i);
    }
    arrayIndexCache.set(parentId, indexMap);
    return indexMap;
  };

  const getMaterialized = (reader: DocReader, id: NodeId): unknown => {
    if (materializedCache.has(id)) {
      return materializedCache.get(id);
    }
    let targetId = id;
    if ((reader.flags(id) & FLAG_IS_KEY) !== 0) {
      const parentId = reader.parent(id);
      if (parentId !== NONE_ID && isJsonObject(reader, parentId)) {
        const valueId = getMappingIndex(reader, parentId).keyIdToValueId.get(id);
        if (valueId !== undefined) targetId = valueId;
      }
    }
    const value = materializeJsonValue(reader, targetId);
    materializedCache.set(id, value);
    return value;
  };

  const resolveParentVariant = (
    reader: DocReader,
    parentId: NodeId,
    active: SchemaRecord,
    nextKey: string | undefined,
  ): SchemaRecord => {
    const cacheKey = `${parentId}\u0000${nextKey ?? ''}`;
    const cached = parentVariantCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const selected = applyConditionalAndVariants(
      active,
      rootSchema,
      getMaterialized(reader, parentId),
      true,
      nextKey,
    ).schema;
    parentVariantCache.set(cacheKey, selected);
    return selected;
  };

  const resolveAtNode = (
    reader: DocReader,
    nodeId: NodeId,
  ): EvaluatedJsonType | null => {
    if (cachedReader !== reader || cachedRev !== reader.rev) {
      clear();
      cachedReader = reader;
      cachedRev = reader.rev;
    }

    if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;
    if (evaluatedCache.has(nodeId)) {
      return evaluatedCache.get(nodeId) ?? null;
    }

    if (!rawSchemaByNode.has(reader.rootId)) {
      rawSchemaByNode.set(reader.rootId, rootSchema);
    }
    if (!pointerCache.has(reader.rootId)) {
      pointerCache.set(reader.rootId, '');
    }

    const chain: NodeId[] = [];
    let cur = nodeId;
    let guard = 0;
    let foundAncestor = false;
    while (true) {
      if (rawSchemaByNode.has(cur)) {
        foundAncestor = true;
        break;
      }
      if (guard >= 100_000) break;
      const parentId = reader.parent(cur);
      if (parentId === NONE_ID || parentId === cur) break;
      chain.push(cur);
      cur = parentId;
      guard += 1;
    }
    if (!foundAncestor) {
      evaluatedCache.set(nodeId, null);
      return null;
    }
    chain.reverse();

    let parentId = cur;
    for (const childId of chain) {
      const parentRaw = rawSchemaByNode.get(parentId);
      if (parentRaw === null || parentRaw === undefined) {
        rawSchemaByNode.set(childId, null);
        break;
      }
      const active = mergeAllOfCached(parentRaw);
      const parentPointer = pointerCache.get(parentId) ?? '';
      if (isJsonObject(reader, parentId)) {
        const key = getMappingIndex(reader, parentId).childToKey.get(childId);
        if (key === undefined) {
          rawSchemaByNode.set(childId, null);
          break;
        }
        pointerCache.set(
          childId,
          `${parentPointer}/${escapeJsonPointerToken(key)}`,
        );
        const effective = needsConditionalOrVariant(active)
          ? resolveParentVariant(reader, parentId, active, key)
          : active;
        const childSchema = selectPropertySchema(effective, key);
        rawSchemaByNode.set(childId, childSchema);
        parentId = childId;
      } else if (isJsonArray(reader, parentId)) {
        const index = getArrayIndex(reader, parentId).get(childId);
        if (index === undefined) {
          rawSchemaByNode.set(childId, null);
          break;
        }
        pointerCache.set(childId, `${parentPointer}/${index}`);
        const effective = needsConditionalOrVariant(active)
          ? resolveParentVariant(reader, parentId, active, undefined)
          : active;
        const childSchema = selectArrayItemSchema(effective, index);
        rawSchemaByNode.set(childId, childSchema);
        parentId = childId;
      } else {
        rawSchemaByNode.set(childId, null);
        break;
      }
    }

    const targetRaw = rawSchemaByNode.get(nodeId) ?? null;
    if (targetRaw === null) {
      evaluatedCache.set(nodeId, null);
      return null;
    }

    const targetBase = mergeAllOfCached(targetRaw);
    const result = needsConditionalOrVariant(targetBase)
      ? applyConditionalAndVariants(
          targetBase,
          rootSchema,
          getMaterialized(reader, nodeId),
          true,
          undefined,
        )
      : { schema: targetBase };
    const pointer =
      pointerCache.get(nodeId) ?? computeJsonPointer(reader, nodeId);
    const evaluated = buildEvaluatedType(rootSchema, pointer, result);
    evaluatedCache.set(nodeId, evaluated);
    return evaluated;
  };

  return {
    rootSchema,
    resolveAtNode,
    clear,
  };
}

function inferTypesFromSchemaRecord(
  schema: SchemaRecord,
  rootSchema: SchemaRecord,
  depth = 0,
): string[] {
  if (depth > MAX_CONDITION_DEPTH) return [];
  const resolved = mergeAllOfShallow(schema, rootSchema, new Set());

  const explicitTypes = normalizeTypeList(resolved['type']);
  if (explicitTypes.length > 0) return explicitTypes;

  if (hasOwn(resolved, 'const')) {
    const inferred = inferTypeOfValue(resolved['const']);
    return inferred === undefined ? [] : [inferred];
  }

  const enumValues = resolved['enum'];
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    const out: string[] = [];
    for (const value of enumValues) {
      const inferred = inferTypeOfValue(value);
      if (inferred !== undefined && !out.includes(inferred)) out.push(inferred);
    }
    if (out.length > 0) return out;
  }

  if (
    isSchemaObject(resolved['properties']) ||
    Array.isArray(resolved['required'])
  ) {
    return ['object'];
  }

  if (
    isSchemaObject(resolved['items']) ||
    Array.isArray(resolved['items']) ||
    Array.isArray(resolved['prefixItems'])
  ) {
    return ['array'];
  }

  const union: string[] = [];
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const branches = resolved[keyword];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      if (!isSchemaObject(branch)) continue;
      for (const typeName of inferTypesFromSchemaRecord(
        branch,
        rootSchema,
        depth + 1,
      )) {
        if (!union.includes(typeName)) union.push(typeName);
      }
    }
  }
  return union;
}

function extractUiHint(schema: SchemaRecord): JsonSchemaHint | undefined {
  const rawHint = schema['x-typetree'];
  if (!isSchemaObject(rawHint)) return undefined;

  const hint: {
    view?: 'block' | 'table' | 'matrix' | 'raw';
    widget?: 'enum' | 'color' | 'date-time' | 'url' | 'multiline' | 'slider';
    columns?: readonly string[];
    hue?: string;
  } = {};

  const rawView = rawHint['view'];
  if (typeof rawView === 'string' && VALID_VIEW_HINTS.has(rawView)) {
    hint.view = rawView as 'block' | 'table' | 'matrix' | 'raw';
  }

  const rawWidget = rawHint['widget'];
  if (typeof rawWidget === 'string' && VALID_WIDGET_HINTS.has(rawWidget)) {
    hint.widget = rawWidget as
      | 'enum'
      | 'color'
      | 'date-time'
      | 'url'
      | 'multiline'
      | 'slider';
  }

  const rawColumns = rawHint['columns'];
  if (
    Array.isArray(rawColumns) &&
    rawColumns.every((column): column is string => typeof column === 'string')
  ) {
    hint.columns = rawColumns.slice();
  }

  const rawHue = rawHint['hue'];
  if (typeof rawHue === 'string') hint.hue = rawHue;

  return Object.keys(hint).length > 0 ? hint : undefined;
}

function extractProperties(
  schema: SchemaRecord,
): Record<string, Record<string, unknown>> | undefined {
  const rawProperties = schema['properties'];
  if (!isSchemaObject(rawProperties)) return undefined;
  const out: Record<string, Record<string, unknown>> = {};
  for (const key of Object.keys(rawProperties)) {
    const value = rawProperties[key];
    if (isSchemaObject(value)) defineSafe(out, key, value);
  }
  return out;
}

function extractRequiredKeys(schema: SchemaRecord): string[] | undefined {
  const rawRequired = schema['required'];
  if (!Array.isArray(rawRequired)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of rawRequired) {
    if (typeof key !== 'string' || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function buildEvaluatedType(
  rootSchema: SchemaRecord,
  pointer: string,
  result: ConditionalVariantResult,
): EvaluatedJsonType {
  const active = result.schema;
  const types = inferTypesFromSchemaRecord(active, rootSchema);

  const out: {
    -readonly [K in keyof EvaluatedJsonType]: EvaluatedJsonType[K];
  } = {
    pointer,
    types,
  };

  if (typeof active['title'] === 'string') out.title = active['title'];
  if (typeof active['description'] === 'string') {
    out.description = active['description'];
  }
  if (Array.isArray(active['enum'])) {
    out.enumValues = (active['enum'] as unknown[]).slice();
  }
  if (hasOwn(active, 'const')) out.constValue = active['const'];
  if (hasOwn(active, 'default')) out.defaultValue = active['default'];
  if (Array.isArray(active['examples'])) {
    out.examples = (active['examples'] as unknown[]).slice();
  }
  if (typeof active['format'] === 'string') out.format = active['format'];
  if (typeof active['pattern'] === 'string') out.pattern = active['pattern'];
  if (typeof active['minimum'] === 'number') {
    out.minimum = active['minimum'];
  }
  if (typeof active['maximum'] === 'number') {
    out.maximum = active['maximum'];
  }

  const requiredKeys = extractRequiredKeys(active);
  if (requiredKeys !== undefined) out.requiredKeys = requiredKeys;

  const properties = extractProperties(active);
  if (properties !== undefined) out.properties = properties;

  let oneOf = result.oneOf;
  if (oneOf === undefined && Array.isArray(active['oneOf'])) {
    oneOf = collectRawVariants(active['oneOf'], rootSchema);
  }
  if (oneOf !== undefined) out.oneOf = oneOf;

  let anyOf = result.anyOf;
  if (anyOf === undefined && Array.isArray(active['anyOf'])) {
    anyOf = collectRawVariants(active['anyOf'], rootSchema);
  }
  if (anyOf !== undefined) out.anyOf = anyOf;

  const uiHint = extractUiHint(active);
  if (uiHint !== undefined) out.uiHint = uiHint;

  return out;
}

export function resolveSchemaAtNode(
  reader: DocReader,
  rootSchema: SchemaRecord,
  nodeId: NodeId,
): EvaluatedJsonType | null {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return null;
  const result = walkSchemaNode(reader, rootSchema, nodeId, true);
  if (result === null) return null;
  return buildEvaluatedType(
    rootSchema,
    computeJsonPointer(reader, nodeId),
    result,
  );
}

function extractDiscriminatorHint(
  branch: SchemaRecord,
  rootSchema: SchemaRecord,
): string | undefined {
  const properties = branch['properties'];
  if (!isSchemaObject(properties)) return undefined;

  const priorityKeys = [
    'kind',
    'type',
    'strategy',
    'mode',
    'variant',
    'tag',
    'format',
  ];
  const orderedKeys: string[] = [];
  for (const key of priorityKeys) {
    if (hasOwn(properties, key)) orderedKeys.push(key);
  }
  for (const key of Object.keys(properties)) {
    if (!orderedKeys.includes(key)) orderedKeys.push(key);
  }

  for (const key of orderedKeys) {
    const rawProp = properties[key];
    if (!isSchemaObject(rawProp)) continue;
    const prop = mergeAllOfShallow(rawProp, rootSchema, new Set());
    if (hasOwn(prop, 'const')) {
      return `${key}: ${rawJsonValue(prop['const'])}`;
    }
    const enumValues = prop['enum'];
    if (Array.isArray(enumValues) && enumValues.length === 1) {
      return `${key}: ${rawJsonValue(enumValues[0])}`;
    }
  }
  return undefined;
}

export function describeSchemaVariants(
  reader: DocReader,
  rootSchema: Record<string, unknown>,
  nodeId: NodeId,
): readonly SchemaVariantInfo[] {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return [];
  const walked = walkSchemaNode(reader, rootSchema, nodeId, true);
  if (walked === null) return [];
  const currentValue = materializeNodeForMatching(reader, nodeId);
  const variants: SchemaVariantInfo[] = [];

  for (const kind of ['oneOf', 'anyOf'] as const) {
    const branches = kind === 'oneOf' ? walked.oneOf : walked.anyOf;
    if (branches === undefined || branches.length === 0) continue;
    for (let index = 0; index < branches.length; index += 1) {
      const branch = branches[index]!;
      const discriminatorHint = extractDiscriminatorHint(branch, rootSchema);

      let title: string;
      const rawTitle = branch['title'];
      if (typeof rawTitle === 'string' && rawTitle.trim().length > 0) {
        title = rawTitle.trim();
      } else if (discriminatorHint !== undefined) {
        title = discriminatorHint;
      } else if (hasOwn(branch, 'const')) {
        title = rawJsonValue(branch['const']);
      } else if (Array.isArray(branch['enum']) && branch['enum'].length > 0) {
        const enumValues = branch['enum'] as unknown[];
        const preview = enumValues
          .slice(0, 3)
          .map((value) => rawJsonValue(value))
          .join(' | ');
        title = enumValues.length > 3 ? `${preview} | ...` : preview;
      } else {
        const types = inferTypesFromSchemaRecord(branch, rootSchema);
        title =
          types.length > 0 ? types.join(' | ') : `Variant ${index + 1}`;
      }

      const rawDescription = branch['description'];
      const description =
        typeof rawDescription === 'string' && rawDescription.trim().length > 0
          ? rawDescription.trim()
          : undefined;

      variants.push({
        index,
        kind,
        title,
        ...(description !== undefined ? { description } : {}),
        ...(discriminatorHint !== undefined ? { discriminatorHint } : {}),
        matchesCurrent: matchesSchemaCondition(
          currentValue,
          branch,
          rootSchema,
        ),
        schema: branch,
      });
    }
  }

  return variants;
}

// ---------------------------------------------------------------------------
// Required-key collection
// ---------------------------------------------------------------------------

export function getMissingRequiredKeys(
  reader: DocReader,
  rootSchema: SchemaRecord,
  mappingNodeId: NodeId,
): readonly string[] {
  if (
    mappingNodeId === NONE_ID ||
    !reader.exists(mappingNodeId) ||
    !isJsonObject(reader, mappingNodeId)
  ) {
    return [];
  }

  const evaluated = resolveSchemaAtNode(reader, rootSchema, mappingNodeId);
  if (
    evaluated?.requiredKeys === undefined ||
    evaluated.requiredKeys.length === 0
  ) {
    return [];
  }

  const existing = new Set<string>();
  for (const pair of mappingPairsOf(reader, mappingNodeId)) {
    existing.add(pair.key);
  }
  return evaluated.requiredKeys.filter((key) => !existing.has(key));
}

// ---------------------------------------------------------------------------
// Default value / skeleton construction
// ---------------------------------------------------------------------------

function defaultStringForFormat(format: unknown): string {
  switch (typeof format === 'string' ? format.toLowerCase() : '') {
    case 'color':
    case 'hex-color':
      return '#4f9cf9';
    case 'date':
      return '2025-01-01';
    case 'date-time':
      return '2025-01-01T00:00:00Z';
    case 'uri':
    case 'url':
      return 'https://example.com';
    case 'email':
      return 'user@example.com';
    case 'uuid':
      return '00000000-0000-4000-8000-000000000000';
    case 'ipv4':
      return '127.0.0.1';
    default:
      return '';
  }
}

function isNullOnlySchema(schema: SchemaRecord): boolean {
  const type = schema['type'];
  if (typeof type === 'string') return type === 'null';
  if (Array.isArray(type)) {
    const types = normalizeTypeList(type);
    return types.length > 0 && types.every((entry) => entry === 'null');
  }
  return hasOwn(schema, 'const') && schema['const'] === null;
}

function pickSkeletonType(schema: SchemaRecord): string | undefined {
  const type = schema['type'];
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) {
    const types = normalizeTypeList(type);
    if (types.length > 0) {
      return types.find((entry) => entry !== 'null') ?? types[0];
    }
  }
  if (
    isSchemaObject(schema['properties']) ||
    Array.isArray(schema['required'])
  ) {
    return 'object';
  }
  if (schema['items'] !== undefined || Array.isArray(schema['prefixItems'])) {
    return 'array';
  }
  return undefined;
}

function buildDefaultJsonValueFromSchema(
  schema: SchemaRecord,
  rootSchema: SchemaRecord,
  depth: number,
): unknown {
  if (depth > MAX_SKELETON_DEPTH) return null;
  const resolved = mergeAllOfShallow(schema, rootSchema, new Set());

  if (hasOwn(resolved, 'default')) return resolved['default'];
  if (hasOwn(resolved, 'const')) return resolved['const'];
  if (Array.isArray(resolved['examples']) && resolved['examples'].length > 0) {
    return resolved['examples'][0];
  }
  if (Array.isArray(resolved['enum']) && resolved['enum'].length > 0) {
    return resolved['enum'][0];
  }

  const hasStructuralBody =
    isSchemaObject(resolved['properties']) ||
    Array.isArray(resolved['required']) ||
    resolved['items'] !== undefined ||
    Array.isArray(resolved['prefixItems']);
  const hasExplicitScalarType =
    resolved['type'] !== undefined &&
    !normalizeTypeList(resolved['type']).every(
      (t) => t === 'object' || t === 'array',
    );
  if (!hasStructuralBody && !hasExplicitScalarType && depth < MAX_SKELETON_DEPTH) {
    const oneOfRaw = resolved['oneOf'];
    const anyOfRaw = resolved['anyOf'];
    const rawBranches =
      Array.isArray(oneOfRaw) && oneOfRaw.length > 0
        ? oneOfRaw
        : Array.isArray(anyOfRaw) && anyOfRaw.length > 0
          ? anyOfRaw
          : undefined;
    if (rawBranches !== undefined) {
      const branches: SchemaRecord[] = [];
      for (const branch of rawBranches) {
        if (!isSchemaObject(branch)) continue;
        branches.push(mergeAllOfShallow(branch, rootSchema, new Set()));
      }
      let chosen: SchemaRecord | undefined;
      for (const branch of branches) {
        if (!isNullOnlySchema(branch)) {
          chosen = branch;
          break;
        }
      }
      if (chosen === undefined) chosen = branches[0];
      if (chosen !== undefined) {
        return buildDefaultJsonValueFromSchema(
          mergeSchemaOver(
            copySchemaOmit(copySchemaOmit(resolved, 'oneOf'), 'anyOf'),
            chosen,
          ),
          rootSchema,
          depth + 1,
        );
      }
    }
  }

  const skeletonType = pickSkeletonType(resolved);
  switch (skeletonType) {
    case 'object': {
      const obj: SchemaRecord = {};
      if (depth < MAX_SKELETON_DEPTH) {
        const seen = new Set<string>();
        const properties = isSchemaObject(resolved['properties'])
          ? (resolved['properties'] as SchemaRecord)
          : undefined;
        const addKey = (key: string): void => {
          if (seen.has(key)) return;
          seen.add(key);
          let propSchema: unknown;
          if (properties !== undefined && hasOwn(properties, key)) {
            propSchema = properties[key];
          } else if (isSchemaObject(resolved['additionalProperties'])) {
            propSchema = resolved['additionalProperties'];
          }
          const value = isSchemaObject(propSchema)
            ? buildDefaultJsonValueFromSchema(propSchema, rootSchema, depth + 1)
            : null;
          defineSafe(obj, key, value);
        };

        if (Array.isArray(resolved['required'])) {
          for (const key of resolved['required']) {
            if (typeof key === 'string') addKey(key);
          }
        }
        if (properties !== undefined) {
          for (const key of Object.keys(properties)) {
            if (seen.has(key)) continue;
            const propRaw = properties[key];
            if (!isSchemaObject(propRaw)) continue;
            const propResolved = mergeAllOfShallow(
              propRaw,
              rootSchema,
              new Set(),
            );
            if (hasOwn(propResolved, 'const')) addKey(key);
          }
        }
      }
      return obj;
    }
    case 'array': {
      const arr: unknown[] = [];
      if (depth < MAX_SKELETON_DEPTH) {
        if (Array.isArray(resolved['prefixItems'])) {
          for (const itemSchema of resolved['prefixItems']) {
            arr.push(
              isSchemaObject(itemSchema)
                ? buildDefaultJsonValueFromSchema(
                    itemSchema,
                    rootSchema,
                    depth + 1,
                  )
                : null,
            );
          }
        } else {
          const minItems = resolved['minItems'];
          const items = resolved['items'];
          if (
            typeof minItems === 'number' &&
            minItems > 0 &&
            isSchemaObject(items)
          ) {
            const count = Math.min(Math.max(0, Math.floor(minItems)), 3);
            for (let i = 0; i < count; i += 1) {
              arr.push(
                buildDefaultJsonValueFromSchema(items, rootSchema, depth + 1),
              );
            }
          }
        }
      }
      return arr;
    }
    case 'string':
      return defaultStringForFormat(resolved['format']);
    case 'integer':
    case 'number': {
      if (typeof resolved['minimum'] === 'number') {
        return resolved['minimum'];
      }
      if (typeof resolved['exclusiveMinimum'] === 'number') {
        return resolved['exclusiveMinimum'] + 1;
      }
      return 0;
    }
    case 'boolean':
      return false;
    case 'null':
    default:
      return null;
  }
}

export function buildDefaultSkeletonFromSchema(
  store: DocStore,
  schemaNode: SchemaRecord,
  rootSchema: SchemaRecord,
  depth = 0,
): SerializedSubtree {
  const value = buildDefaultJsonValueFromSchema(schemaNode, rootSchema, depth);
  return buildJsonSubtreeFromValue(store, value);
}

// ---------------------------------------------------------------------------
// Switch variant transaction (in-place node replacement)
// ---------------------------------------------------------------------------

export interface BuildVariantSwitchOptions {
  readonly preserveCompatibleFields?: boolean;
}

function buildReplacementVariantTransaction(
  store: DocStore,
  nodeId: NodeId,
  nextSubtree: SerializedSubtree,
  label: string,
): Transaction | null {
  const parentId = store.reader.parent(nodeId);
  let childIndex = -1;
  if (parentId !== NONE_ID) {
    childIndex = childIdsOf(store.reader, parentId).indexOf(nodeId);
    if (childIndex < 0) return null;
  } else if (nodeId !== store.reader.rootId) {
    return null;
  }

  if (parentId !== NONE_ID) {
    const step: SpliceChildrenStep = {
      type: 'SpliceChildren',
      parentId,
      index: childIndex,
      deleteCount: 1,
      insert: [nextSubtree],
    };
    return {
      steps: [step],
      selectionBefore: store.selection.peek(),
      selectionAfter: {
        type: 'nodes',
        anchorId: nextSubtree.id,
        focusId: nextSubtree.id,
        nodeIds: [nextSubtree.id],
      },
      label,
      origin: 'schema.switchVariant',
      addToHistory: true,
    };
  }

  if (nodeId === store.reader.rootId) {
    const rootIsObject = isJsonObject(store.reader, nodeId);
    const rootIsArray = isJsonArray(store.reader, nodeId);
    if (
      (rootIsObject && nextSubtree.kind === NodeKind.Mapping) ||
      (rootIsArray && nextSubtree.kind === NodeKind.Sequence)
    ) {
      const step: SpliceChildrenStep = {
        type: 'SpliceChildren',
        parentId: nodeId,
        index: 0,
        deleteCount: store.reader.childCount(nodeId),
        insert: nextSubtree.children,
      };
      return {
        steps: [step],
        selectionAfter: {
          type: 'nodes',
          anchorId: nodeId,
          focusId: nodeId,
          nodeIds: [nodeId],
        },
        label,
        origin: 'schema.switchVariant',
        addToHistory: true,
      };
    }
    if (
      store.reader.kind(nodeId) === NodeKind.Scalar &&
      nextSubtree.kind === NodeKind.Scalar
    ) {
      const step: SetScalarStep = {
        type: 'SetScalar',
        nodeId,
        value: nextSubtree.raw ?? 'null',
        subKind: nextSubtree.subKind as ScalarSubKind,
      };
      return {
        steps: [step],
        label,
        origin: 'schema.switchVariant',
        addToHistory: true,
      };
    }
  }

  return null;
}

export function buildSwitchVariantTransaction(
  store: DocStore,
  nodeId: NodeId,
  variantSchema: SchemaRecord,
  rootSchema: SchemaRecord,
): Transaction | null {
  if (
    nodeId === NONE_ID ||
    !store.reader.exists(nodeId) ||
    (store.reader.flags(nodeId) & FLAG_IS_KEY) !== 0
  ) {
    return null;
  }

  const nextSubtree = buildDefaultSkeletonFromSchema(
    store,
    variantSchema,
    rootSchema,
    0,
  );
  const resolvedVariant = mergeAllOfShallow(variantSchema, rootSchema, new Set());
  const rawTitle = resolvedVariant['title'];
  const label =
    typeof rawTitle === 'string' && rawTitle.trim().length > 0
      ? `Switch variant to ${rawTitle}`
      : 'Switch variant';
  return buildReplacementVariantTransaction(
    store,
    nodeId,
    nextSubtree,
    label,
  );
}

export function buildVariantSwitchTransaction(
  store: DocStore,
  nodeId: NodeId,
  variantSchema: SchemaRecord,
  rootSchema: SchemaRecord,
  options?: BuildVariantSwitchOptions,
): Transaction | null {
  if (
    nodeId === NONE_ID ||
    !store.reader.exists(nodeId) ||
    (store.reader.flags(nodeId) & FLAG_IS_KEY) !== 0
  ) {
    return null;
  }

  const preserveCompatibleFields = options?.preserveCompatibleFields ?? true;
  if (!preserveCompatibleFields) {
    return buildSwitchVariantTransaction(
      store,
      nodeId,
      variantSchema,
      rootSchema,
    );
  }

  const resolvedVariant = mergeAllOfShallow(variantSchema, rootSchema, new Set());
  if (
    isJsonObject(store.reader, nodeId) &&
    pickSkeletonType(resolvedVariant) === 'object'
  ) {
    const currentValue = materializeJsonValue(store.reader, nodeId);
    const skeleton = buildDefaultJsonValueFromSchema(
      resolvedVariant,
      rootSchema,
      0,
    );
    if (isSchemaObject(currentValue) && isSchemaObject(skeleton)) {
      const properties = resolvedVariant['properties'];
      const discriminatorKeys = new Set<string>();
      if (isSchemaObject(properties)) {
        for (const key of Object.keys(properties)) {
          const rawProp = properties[key];
          if (!isSchemaObject(rawProp)) continue;
          const prop = mergeAllOfShallow(rawProp, rootSchema, new Set());
          if (hasOwn(prop, 'const')) {
            discriminatorKeys.add(key);
          } else if (
            Array.isArray(prop['enum']) &&
            prop['enum'].length === 1
          ) {
            discriminatorKeys.add(key);
          }
        }
      }

      const preserved: SchemaRecord = {};
      for (const key of Object.keys(currentValue)) {
        if (discriminatorKeys.has(key)) continue;
        const propSchema = selectPropertySchema(resolvedVariant, key);
        if (propSchema !== null) {
          if (
            matchesSchemaCondition(currentValue[key], propSchema, rootSchema)
          ) {
            defineSafe(preserved, key, currentValue[key]);
          }
        } else if (
          !isSchemaObject(resolvedVariant['properties']) &&
          !isSchemaObject(resolvedVariant['patternProperties']) &&
          resolvedVariant['additionalProperties'] !== false
        ) {
          defineSafe(preserved, key, currentValue[key]);
        }
      }

      const mergedObj: SchemaRecord = {};
      for (const key of Object.keys(skeleton)) {
        if (!discriminatorKeys.has(key) && hasOwn(preserved, key)) {
          defineSafe(mergedObj, key, preserved[key]);
        } else {
          defineSafe(mergedObj, key, skeleton[key]);
        }
      }
      for (const key of Object.keys(preserved)) {
        if (!hasOwn(mergedObj, key)) {
          defineSafe(mergedObj, key, preserved[key]);
        }
      }

      const nextSubtree = buildJsonSubtreeFromValue(store, mergedObj);
      const rawTitle = resolvedVariant['title'];
      const label =
        typeof rawTitle === 'string' && rawTitle.trim().length > 0
          ? `Switch variant to ${rawTitle}`
          : 'Switch variant';
      return buildReplacementVariantTransaction(
        store,
        nodeId,
        nextSubtree,
        label,
      );
    }
  }

  return buildSwitchVariantTransaction(
    store,
    nodeId,
    variantSchema,
    rootSchema,
  );
}

// ---------------------------------------------------------------------------
// Table column inference
// ---------------------------------------------------------------------------

function extractHintColumns(schema: SchemaRecord): readonly string[] | undefined {
  const rawHint = schema['x-typetree'];
  if (!isSchemaObject(rawHint)) return undefined;
  const columns = rawHint['columns'];
  if (!Array.isArray(columns)) return undefined;
  if (!columns.every((column): column is string => typeof column === 'string')) {
    return undefined;
  }
  return columns;
}

export function inferTableColumnsFromSchema(
  rootSchema: SchemaRecord,
  reader: DocReader,
  tableNodeId: NodeId,
): readonly string[] | undefined {
  const walked = walkSchemaNode(reader, rootSchema, tableNodeId, true);
  if (walked === null) return undefined;

  const merged = walked.schema;
  const hintColumns = extractHintColumns(merged);
  if (hintColumns !== undefined && hintColumns.length > 0) {
    return dedupeStrings(hintColumns);
  }

  let itemSchema: SchemaRecord | undefined;
  if (isSchemaObject(merged['items'])) {
    itemSchema = merged['items'];
  } else if (
    Array.isArray(merged['prefixItems']) &&
    isSchemaObject(merged['prefixItems'][0])
  ) {
    itemSchema = merged['prefixItems'][0] as SchemaRecord;
  }
  if (itemSchema === undefined) return undefined;

  const itemResolved = mergeAllOfShallow(itemSchema, rootSchema, new Set());
  const itemHintColumns = extractHintColumns(itemResolved);
  if (itemHintColumns !== undefined && itemHintColumns.length > 0) {
    return dedupeStrings(itemHintColumns);
  }

  const properties = itemResolved['properties'];
  const required = itemResolved['required'];
  const hasProperties = isSchemaObject(properties);
  const hasRequired = Array.isArray(required);
  if (hasProperties || hasRequired) {
    const requiredKeys = Array.isArray(required)
      ? required.filter((key): key is string => typeof key === 'string')
      : [];
    const propertyKeys = isSchemaObject(properties)
      ? Object.keys(properties)
      : [];
    return dedupeStrings([...requiredKeys, ...propertyKeys]);
  }

  const variants: SchemaRecord[] = [];
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const branches = itemResolved[keyword];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      if (!isSchemaObject(branch)) continue;
      variants.push(mergeAllOfShallow(branch, rootSchema, new Set()));
    }
  }
  if (variants.length > 0) {
    const requiredKeys: string[] = [];
    const propertyKeys: string[] = [];
    for (const variant of variants) {
      const variantRequired = variant['required'];
      if (Array.isArray(variantRequired)) {
        for (const key of variantRequired) {
          if (typeof key === 'string') requiredKeys.push(key);
        }
      }
    }
    for (const variant of variants) {
      const variantProperties = variant['properties'];
      if (!isSchemaObject(variantProperties)) continue;
      for (const key of Object.keys(variantProperties)) {
        propertyKeys.push(key);
      }
    }
    const columns = dedupeStrings([...requiredKeys, ...propertyKeys]);
    if (columns.length > 0) return columns;
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Schema provider: validation, field descriptors, completions, type inference
// ---------------------------------------------------------------------------

function evaluateSchemaAtSchema(
  rootSchema: SchemaRecord,
  schema: SchemaRecord,
  pointer: string,
  value: unknown,
  hasValue: boolean,
  nextPropertyKey?: string,
): EvaluatedJsonType {
  const merged = mergeAllOfShallow(schema, rootSchema, new Set());
  let result: ConditionalVariantResult;
  if (needsConditionalOrVariant(merged)) {
    result = applyConditionalAndVariants(
      merged,
      rootSchema,
      value,
      hasValue,
      nextPropertyKey,
    );
  } else {
    result = { schema: merged };
  }
  return buildEvaluatedType(rootSchema, pointer, result);
}

function valueKindsForTypes(
  types: readonly string[],
): readonly NodeKind[] | undefined {
  const out: NodeKind[] = [];
  const seen = new Set<number>();
  const add = (kind: NodeKind): void => {
    if (seen.has(kind)) return;
    seen.add(kind);
    out.push(kind);
  };
  for (const typeName of types) {
    if (typeName === 'object') add(NodeKind.Mapping);
    else if (typeName === 'array') add(NodeKind.Sequence);
    else add(NodeKind.Scalar);
  }
  return out.length > 0 ? out : undefined;
}

function rawJsonValue(value: unknown): string {
  try {
    const encoded = stringifyJsonValueLossless(value);
    return encoded.length === 0 ? 'null' : encoded;
  } catch {
    return 'null';
  }
}

function completionLabel(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return rawJsonValue(value);
}

type NodeSchemaResolver = (
  reader: DocReader,
  nodeId: NodeId,
) => EvaluatedJsonType | null;

function keyCompletionItemsAtMapping(
  reader: DocReader,
  rootSchema: SchemaRecord,
  mappingNodeId: NodeId,
  resolve?: NodeSchemaResolver,
): SchemaCompletionItem[] {
  if (
    mappingNodeId === NONE_ID ||
    !reader.exists(mappingNodeId) ||
    !isJsonObject(reader, mappingNodeId)
  ) {
    return [];
  }

  const evaluated =
    resolve !== undefined
      ? resolve(reader, mappingNodeId)
      : resolveSchemaAtNode(reader, rootSchema, mappingNodeId);
  if (evaluated === null) return [];

  const existing = new Set<string>();
  for (const pair of mappingPairsOf(reader, mappingNodeId)) {
    existing.add(pair.key);
  }

  const requiredKeys = evaluated.requiredKeys ?? [];
  const requiredSet = new Set(requiredKeys);
  const missingRequired = requiredKeys.filter((key) => !existing.has(key));
  const properties = evaluated.properties ?? {};
  const items: SchemaCompletionItem[] = [];

  const describePropDetail = (
    key: string,
    isRequired: boolean,
  ): string | undefined => {
    const rawProp = hasOwn(properties, key) ? properties[key] : undefined;
    let desc: string | undefined;
    if (isSchemaObject(rawProp)) {
      const propResolved = mergeAllOfShallow(rawProp, rootSchema, new Set());
      if (typeof propResolved['description'] === 'string') {
        desc = propResolved['description'];
      } else {
        const propTypes = inferTypesFromSchemaRecord(propResolved, rootSchema);
        if (propTypes.length > 0) desc = propTypes.join(' | ');
      }
    }
    if (isRequired) {
      return desc !== undefined ? `required · ${desc}` : 'required';
    }
    return desc;
  };

  for (const key of missingRequired) {
    const detail = describePropDetail(key, true);
    items.push({
      label: key,
      kind: 'key',
      insertText: key,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  if (missingRequired.length > 0) {
    const snippetObject: SchemaRecord = {};
    for (const key of missingRequired) {
      const rawProp = hasOwn(properties, key) ? properties[key] : undefined;
      const propValue = isSchemaObject(rawProp)
        ? buildDefaultJsonValueFromSchema(rawProp, rootSchema, 0)
        : null;
      defineSafe(snippetObject, key, propValue);
    }
    items.push({
      label: 'Insert required fields',
      kind: 'snippet',
      insertText: rawJsonValue(snippetObject),
      detail: missingRequired.join(', '),
    });
  }

  for (const key of Object.keys(properties)) {
    if (existing.has(key) || requiredSet.has(key)) continue;
    const detail = describePropDetail(key, false);
    items.push({
      label: key,
      kind: 'key',
      insertText: key,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  return items;
}

function valueCompletionItemsFromEvaluated(
  evaluated: EvaluatedJsonType,
  rootSchema: SchemaRecord,
): SchemaCompletionItem[] {
  const items: SchemaCompletionItem[] = [];
  const seenValues = new Set<string>();

  const addValue = (value: unknown): void => {
    const insertText = rawJsonValue(value);
    if (seenValues.has(insertText)) return;
    seenValues.add(insertText);
    items.push({
      label: completionLabel(value),
      kind: 'value',
      insertText,
    });
  };

  if (hasOwn(evaluated, 'constValue')) addValue(evaluated.constValue);
  if (Array.isArray(evaluated.enumValues)) {
    for (const value of evaluated.enumValues) addValue(value);
  }
  if (evaluated.types.includes('boolean')) {
    addValue(true);
    addValue(false);
  }
  if (evaluated.types.includes('null')) addValue(null);
  if (hasOwn(evaluated, 'defaultValue')) addValue(evaluated.defaultValue);
  if (Array.isArray(evaluated.examples)) {
    for (const example of evaluated.examples) addValue(example);
  }

  const addVariantSnippets = (
    branches: readonly SchemaRecord[] | undefined,
  ): void => {
    if (branches === undefined) return;
    for (let i = 0; i < branches.length; i += 1) {
      const branch = branches[i]!;
      const rawTitle = branch['title'];
      const title =
        typeof rawTitle === 'string' && rawTitle.trim().length > 0
          ? rawTitle
          : undefined;
      const value = buildDefaultJsonValueFromSchema(branch, rootSchema, 0);
      items.push({
        label: title ?? `Variant ${i + 1}`,
        kind: 'snippet',
        insertText: rawJsonValue(value),
      });
    }
  };

  addVariantSnippets(evaluated.oneOf);
  addVariantSnippets(evaluated.anyOf);

  return items;
}

function completeValueAtNode(
  reader: DocReader,
  rootSchema: SchemaRecord,
  nodeId: NodeId,
  resolve?: NodeSchemaResolver,
): SchemaCompletionItem[] {
  const evaluated =
    resolve !== undefined
      ? resolve(reader, nodeId)
      : resolveSchemaAtNode(reader, rootSchema, nodeId);
  if (evaluated === null) return [];
  return valueCompletionItemsFromEvaluated(evaluated, rootSchema);
}

function completeSlotSelection(
  reader: DocReader,
  rootSchema: SchemaRecord,
  selection: Extract<SemanticSelection, { type: 'slot' }>,
  resolve?: NodeSchemaResolver,
): SchemaCompletionItem[] {
  const parentId = selection.parentId;
  if (parentId === NONE_ID || !reader.exists(parentId)) return [];

  if (isJsonObject(reader, parentId)) {
    if (selection.fieldKey === undefined) {
      return keyCompletionItemsAtMapping(reader, rootSchema, parentId, resolve);
    }
    const fieldKey = selection.fieldKey;
    const existingPair = mappingPairsOf(reader, parentId).find(
      (pair) => pair.key === fieldKey,
    );
    if (existingPair !== undefined && reader.exists(existingPair.valueId)) {
      return completeValueAtNode(
        reader,
        rootSchema,
        existingPair.valueId,
        resolve,
      );
    }

    const parentSchema = walkSchemaNode(
      reader,
      rootSchema,
      parentId,
      true,
      fieldKey,
    );
    if (parentSchema === null) return [];
    const propSchema = selectPropertySchema(parentSchema.schema, fieldKey);
    if (propSchema === null) return [];
    const pointer = `${computeJsonPointer(reader, parentId)}/${escapeJsonPointerToken(
      fieldKey,
    )}`;
    const evaluated = evaluateSchemaAtSchema(
      rootSchema,
      propSchema,
      pointer,
      undefined,
      false,
    );
    return valueCompletionItemsFromEvaluated(evaluated, rootSchema);
  }

  if (isJsonArray(reader, parentId)) {
    const index = selection.index;
    if (index >= 0 && index < reader.childCount(parentId)) {
      const existingChild = reader.childAt(parentId, index);
      if (existingChild !== NONE_ID && reader.exists(existingChild)) {
        return completeValueAtNode(reader, rootSchema, existingChild, resolve);
      }
    }
    const parentSchema = walkSchemaNode(
      reader,
      rootSchema,
      parentId,
      true,
      undefined,
    );
    if (parentSchema === null) return [];
    const itemSchema = selectArrayItemSchema(parentSchema.schema, index);
    if (itemSchema === null) return [];
    const pointer = `${computeJsonPointer(reader, parentId)}/${Math.max(
      0,
      index,
    )}`;
    const evaluated = evaluateSchemaAtSchema(
      rootSchema,
      itemSchema,
      pointer,
      undefined,
      false,
    );
    return valueCompletionItemsFromEvaluated(evaluated, rootSchema);
  }

  return [];
}

function completeSelectionAtNode(
  reader: DocReader,
  rootSchema: SchemaRecord,
  nodeId: NodeId,
  resolve?: NodeSchemaResolver,
): SchemaCompletionItem[] {
  if (nodeId === NONE_ID || !reader.exists(nodeId)) return [];
  if ((reader.flags(nodeId) & FLAG_IS_KEY) !== 0) {
    const parentId = reader.parent(nodeId);
    return keyCompletionItemsAtMapping(reader, rootSchema, parentId, resolve);
  }
  if (isJsonObject(reader, nodeId)) {
    return keyCompletionItemsAtMapping(reader, rootSchema, nodeId, resolve);
  }
  return completeValueAtNode(reader, rootSchema, nodeId, resolve);
}

function completeCellSelection(
  reader: DocReader,
  rootSchema: SchemaRecord,
  selection: Extract<SemanticSelection, { type: 'cells' }>,
  resolve?: NodeSchemaResolver,
): SchemaCompletionItem[] {
  const coord = reader.exists(selection.focus.rowId)
    ? selection.focus
    : selection.anchor;
  const cellNodeId = coord.cellNodeId;
  if (
    cellNodeId !== undefined &&
    cellNodeId !== NONE_ID &&
    reader.exists(cellNodeId)
  ) {
    return completeValueAtNode(reader, rootSchema, cellNodeId, resolve);
  }

  const rowId = coord.rowId;
  if (rowId === NONE_ID || !reader.exists(rowId) || coord.colKey.length === 0) {
    return [];
  }
  if (!isJsonObject(reader, rowId)) return [];

  const rowSchema = walkSchemaNode(
    reader,
    rootSchema,
    rowId,
    true,
    coord.colKey,
  );
  if (rowSchema === null) return [];
  const propSchema = selectPropertySchema(rowSchema.schema, coord.colKey);
  if (propSchema === null) return [];
  const pointer = `${computeJsonPointer(reader, rowId)}/${escapeJsonPointerToken(
    coord.colKey,
  )}`;
  const evaluated = evaluateSchemaAtSchema(
    rootSchema,
    propSchema,
    pointer,
    undefined,
    false,
  );
  return valueCompletionItemsFromEvaluated(evaluated, rootSchema);
}

export function createJsonSchemaProvider(
  getSchema: () => SchemaRecord | null,
  validator?: JsonSchemaValidator,
): SchemaProvider {
  let activeValidator: JsonSchemaValidator | undefined = validator;
  const getValidator = (): JsonSchemaValidator => {
    activeValidator ??= new JsonSchemaValidator();
    return activeValidator;
  };
  let cachedSchema: SchemaRecord | null = null;
  let resolutionCache: SchemaResolutionCache | null = null;
  const getCache = (schema: SchemaRecord): SchemaResolutionCache => {
    if (cachedSchema !== schema || resolutionCache === null) {
      cachedSchema = schema;
      resolutionCache = createSchemaResolutionCache(schema);
    }
    return resolutionCache;
  };

  return {
    id: 'json-schema',

    validate(reader, rootId) {
      const schema = getSchema();
      if (schema === null) return [];
      return getValidator().validateDocument(reader, schema, rootId);
    },

    fieldsFor(reader, mappingNodeId) {
      const schema = getSchema();
      if (schema === null) return [];
      const evaluated = getCache(schema).resolveAtNode(reader, mappingNodeId);
      if (evaluated === null) return [];

      const requiredKeys = evaluated.requiredKeys ?? [];
      const requiredSet = new Set(requiredKeys);
      const properties = evaluated.properties ?? {};
      const orderedKeys = dedupeStrings([
        ...requiredKeys,
        ...Object.keys(properties),
      ]);

      const out: SchemaFieldDescriptor[] = [];
      for (const key of orderedKeys) {
        const required = requiredSet.has(key);
        const rawProp = hasOwn(properties, key) ? properties[key] : undefined;
        const propSchema = isSchemaObject(rawProp)
          ? mergeAllOfShallow(rawProp, schema, new Set())
          : undefined;

        const descriptor: {
          -readonly [K in keyof SchemaFieldDescriptor]: SchemaFieldDescriptor[K];
        } = {
          key,
          required,
        };

        if (
          propSchema !== undefined &&
          typeof propSchema['description'] === 'string'
        ) {
          descriptor.description = propSchema['description'];
        }

        if (propSchema !== undefined) {
          const valueKinds = valueKindsForTypes(
            inferTypesFromSchemaRecord(propSchema, schema),
          );
          if (valueKinds !== undefined) descriptor.valueKinds = valueKinds;
          if (hasOwn(propSchema, 'default')) {
            descriptor.defaultRaw = rawJsonValue(propSchema['default']);
          } else if (hasOwn(propSchema, 'const')) {
            descriptor.defaultRaw = rawJsonValue(propSchema['const']);
          } else if (
            Array.isArray(propSchema['enum']) &&
            propSchema['enum'].length > 0
          ) {
            descriptor.defaultRaw = rawJsonValue(propSchema['enum'][0]);
          }
        }

        out.push(descriptor);
      }
      return out;
    },

    complete(reader, selection) {
      const schema = getSchema();
      if (schema === null) return [];
      const cache = getCache(schema);
      const resolver: NodeSchemaResolver = (targetReader, nodeId) =>
        cache.resolveAtNode(targetReader, nodeId);

      switch (selection.type) {
        case 'slot':
          return completeSlotSelection(reader, schema, selection, resolver);
        case 'nodes': {
          let nodeId = selection.focusId;
          if (
            nodeId === NONE_ID ||
            !reader.exists(nodeId)
          ) {
            nodeId = reader.exists(selection.anchorId)
              ? selection.anchorId
              : (selection.nodeIds[0] ?? NONE_ID);
          }
          return completeSelectionAtNode(reader, schema, nodeId, resolver);
        }
        case 'text':
          return completeSelectionAtNode(
            reader,
            schema,
            selection.nodeId,
            resolver,
          );
        case 'cells':
          return completeCellSelection(reader, schema, selection, resolver);
      }
    },

    inferType(reader, nodeId) {
      const schema = getSchema();
      if (schema === null) return undefined;
      const evaluated = getCache(schema).resolveAtNode(reader, nodeId);
      if (evaluated === null) return undefined;

      if (hasOwn(evaluated, 'constValue')) {
        return `const(${rawJsonValue(evaluated.constValue)})`;
      }
      if (
        evaluated.enumValues !== undefined &&
        evaluated.enumValues.length > 0
      ) {
        const maxShown = 6;
        const shown = evaluated.enumValues
          .slice(0, maxShown)
          .map((value) => rawJsonValue(value))
          .join(' | ');
        const suffix = evaluated.enumValues.length > maxShown ? ' | ...' : '';
        return `enum(${shown}${suffix})`;
      }
      if (evaluated.types.length > 0) {
        const format =
          typeof evaluated.format === 'string' ? evaluated.format : undefined;
        return evaluated.types
          .map((typeName) =>
            typeName === 'string' && format !== undefined
              ? `string<${format}>`
              : typeName,
          )
          .join(' | ');
      }
      if (evaluated.title !== undefined) return evaluated.title;
      return undefined;
    },
  };
}

export const createCachedJsonSchemaProvider = createJsonSchemaProvider;
