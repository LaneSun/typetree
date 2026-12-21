import {
  NONE_ID,
  NodeKind,
  ScalarSubKind,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import AjvDefault from 'ajv';
import Ajv2020Default from 'ajv/dist/2020.js';
import Ajv2019Default from 'ajv/dist/2019.js';
import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import {
  computeJsonPointer,
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
  readJsonNumberRaw,
} from '../contracts.js';

export interface SchemaValidationIssue {
  readonly nodeId: NodeId;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly code: string;
  readonly missingKey?: string;
  readonly additionalKey?: string;
  readonly allowedValues?: readonly unknown[];
  readonly expectedType?: string;
  readonly instancePath?: string;
}

// ---------------------------------------------------------------------------
// Ajv instance setup
// ---------------------------------------------------------------------------

type AjvCtor<T> = new (opts?: Options) => T;

function unwrapAjvCtor<T>(
  mod: AjvCtor<T> | { readonly default: AjvCtor<T> },
): AjvCtor<T> {
  return typeof mod === 'function' ? mod : mod.default;
}

interface AjvLike {
  addFormat(name: string, format: (data: string) => boolean): unknown;
  removeSchema(schemaKeyRef?: object | string | RegExp): unknown;
  compile(schema: Record<string, unknown>): ValidateFunction;
}

const AjvClass = unwrapAjvCtor<AjvLike>(
  AjvDefault as unknown as
    | AjvCtor<AjvLike>
    | { readonly default: AjvCtor<AjvLike> },
);
const Ajv2020Class = unwrapAjvCtor<AjvLike>(
  Ajv2020Default as unknown as
    | AjvCtor<AjvLike>
    | { readonly default: AjvCtor<AjvLike> },
);
const Ajv2019Class = unwrapAjvCtor<AjvLike>(
  Ajv2019Default as unknown as
    | AjvCtor<AjvLike>
    | { readonly default: AjvCtor<AjvLike> },
);

// ---------------------------------------------------------------------------
// Draft detection & schema normalization
// ---------------------------------------------------------------------------

export type JsonSchemaDraft = '2020-12' | '2019-09' | 'draft-07';

export function detectJsonSchemaDraft(
  schema: Record<string, unknown>,
): JsonSchemaDraft {
  const raw = schema['$schema'];
  if (typeof raw === 'string') {
    const lower = raw.toLowerCase();
    if (
      lower.includes('draft-07') ||
      lower.includes('draft/07') ||
      lower.includes('draft-06') ||
      lower.includes('draft/06') ||
      lower.includes('draft-04') ||
      lower.includes('draft/04')
    ) {
      return 'draft-07';
    }
    if (lower.includes('2019-09')) return '2019-09';
  }
  return '2020-12';
}

function cloneOmittingSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const clone: Record<string, unknown> = {};
  for (const key of Object.keys(schema)) {
    if (key === '$schema') continue;
    Object.defineProperty(clone, key, {
      value: schema[key],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clone;
}

function normalizeSchemaForDraft(
  schema: Record<string, unknown>,
  draft: JsonSchemaDraft,
): Record<string, unknown> {
  const $schema = schema['$schema'];
  if (typeof $schema !== 'string') return schema;
  let accepted: readonly string[];
  switch (draft) {
    case 'draft-07':
      accepted = [
        'http://json-schema.org/draft-07/schema',
        'http://json-schema.org/draft-07/schema#',
      ];
      break;
    case '2019-09':
      accepted = [
        'https://json-schema.org/draft/2019-09/schema',
        'https://json-schema.org/draft/2019-09/schema#',
      ];
      break;
    case '2020-12':
      accepted = [
        'https://json-schema.org/draft/2020-12/schema',
        'https://json-schema.org/draft/2020-12/schema#',
      ];
      break;
  }
  if (accepted.includes($schema)) return schema;
  return cloneOmittingSchema(schema);
}

// ---------------------------------------------------------------------------
// Built-in lightweight formats
// ---------------------------------------------------------------------------

const HEX_COLOR_RE =
  /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const CSS_COLOR_FN_RE =
  /^(?:rgba?|hsla?|oklch)\((?=[^()\d]*\d)[0-9a-zA-Z.%+\-/,\s]{1,80}\)$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

function parseTwoDigits(raw: string | undefined): number {
  return raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
}

function validateDateFormat(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (match === null) return false;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  return isValidCalendarDate(year, month, day);
}

function validateDateTimeFormat(value: string): boolean {
  const match = DATE_TIME_RE.exec(value);
  if (match === null) return false;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  if (!isValidCalendarDate(year, month, day)) return false;
  const hours = parseTwoDigits(match[4]);
  const minutes = parseTwoDigits(match[5]);
  const seconds = parseTwoDigits(match[6]);
  if (hours < 0 || hours > 23) return false;
  if (minutes < 0 || minutes > 59) return false;
  if (seconds < 0 || seconds > 60) return false;
  if (match[8] !== undefined) {
    const tzHours = parseTwoDigits(match[9]);
    const tzMinutes = parseTwoDigits(match[10]);
    if (tzHours < 0 || tzHours > 23) return false;
    if (tzMinutes < 0 || tzMinutes > 59) return false;
  }
  return true;
}

function validateEmailFormat(value: string): boolean {
  if (value.length === 0 || value.length > 254) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length === 0 || local.length > 64) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return false;
  }
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  if (domain.length === 0 || domain.length > 253) return false;
  if (domain.startsWith('.') || domain.endsWith('.')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)) {
      return false;
    }
  }
  return true;
}

function validateUriFormat(value: string): boolean {
  if (value.length === 0) return false;
  if (CONTROL_OR_WHITESPACE_RE.test(value)) return false;
  if (!URI_SCHEME_RE.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const URL_SCHEMES = new Set<string>([
  'http:',
  'https:',
  'ftp:',
  'ws:',
  'wss:',
  'file:',
  'mailto:',
]);

const URL_SCHEMES_REQUIRING_HOST = new Set<string>([
  'http:',
  'https:',
  'ftp:',
  'ws:',
  'wss:',
]);

function validateUrlFormat(value: string): boolean {
  if (value.length === 0) return false;
  if (CONTROL_OR_WHITESPACE_RE.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (!URL_SCHEMES.has(parsed.protocol)) return false;
  if (
    URL_SCHEMES_REQUIRING_HOST.has(parsed.protocol) &&
    parsed.hostname.length === 0
  ) {
    return false;
  }
  return true;
}

function validateIpv4Format(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

export const BUILTIN_FORMAT_VALIDATORS: Readonly<
  Record<string, (value: string) => boolean>
> = Object.freeze({
  color: (value: string): boolean =>
    HEX_COLOR_RE.test(value) || CSS_COLOR_FN_RE.test(value),
  'hex-color': (value: string): boolean => HEX_COLOR_RE.test(value),
  date: validateDateFormat,
  'date-time': validateDateTimeFormat,
  email: validateEmailFormat,
  uri: validateUriFormat,
  url: validateUrlFormat,
  uuid: (value: string): boolean => UUID_RE.test(value),
  ipv4: validateIpv4Format,
});

export function validateBuiltinFormat(format: string, value: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(BUILTIN_FORMAT_VALIDATORS, format)) {
    return true;
  }
  const validator = BUILTIN_FORMAT_VALIDATORS[format];
  return validator === undefined ? true : validator(value);
}

// ---------------------------------------------------------------------------
// Ajv singleton instances per draft
// ---------------------------------------------------------------------------

function createAjvInstance(Ctor: AjvCtor<AjvLike>): AjvLike {
  const ajv = new Ctor({
    allErrors: true,
    strict: false,
    validateFormats: true,
    logger: false,
  });
  for (const [name, validator] of Object.entries(BUILTIN_FORMAT_VALIDATORS)) {
    ajv.addFormat(name, validator);
  }
  return ajv;
}

let ajvDraft07: AjvLike | undefined;
let ajv2019: AjvLike | undefined;
let ajv2020: AjvLike | undefined;

function getAjvInstance(draft: JsonSchemaDraft): AjvLike {
  switch (draft) {
    case 'draft-07':
      ajvDraft07 ??= createAjvInstance(AjvClass);
      return ajvDraft07;
    case '2019-09':
      ajv2019 ??= createAjvInstance(Ajv2019Class);
      return ajv2019;
    case '2020-12':
      ajv2020 ??= createAjvInstance(Ajv2020Class);
      return ajv2020;
  }
}

// ---------------------------------------------------------------------------
// JSON Pointer helpers
// ---------------------------------------------------------------------------

export function unescapeJsonPointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

export function escapeJsonPointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function resolveNodeByJsonPointer(
  reader: DocReader,
  pointer: string,
  rootId?: NodeId,
): NodeId {
  const startId = rootId ?? reader.rootId;
  if (startId === NONE_ID || !reader.exists(startId)) return NONE_ID;

  let normalized = pointer;
  if (normalized.startsWith('#')) normalized = normalized.slice(1);
  if (normalized === '') return startId;
  if (!normalized.startsWith('/')) return NONE_ID;

  const tokens = normalized.slice(1).split('/');
  let current = startId;
  for (const rawToken of tokens) {
    if (current === NONE_ID || !reader.exists(current)) return NONE_ID;
    const token = unescapeJsonPointerToken(rawToken);
    if (isJsonObject(reader, current)) {
      let next: NodeId = NONE_ID;
      for (const pair of mappingPairsOf(reader, current)) {
        if (pair.key === token) next = pair.valueId;
      }
      if (next === NONE_ID) return NONE_ID;
      current = next;
    } else if (isJsonArray(reader, current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token)) return NONE_ID;
      const index = Number(token);
      if (!Number.isSafeInteger(index)) return NONE_ID;
      const next = reader.childAt(current, index);
      if (next === NONE_ID) return NONE_ID;
      current = next;
    } else {
      return NONE_ID;
    }
  }
  return current;
}

// ---------------------------------------------------------------------------
// Stable schema hashing & validator cache
// ---------------------------------------------------------------------------

function stableStringify(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') {
    return Number.isFinite(value as number)
      ? String(value)
      : JSON.stringify(String(value));
  }
  if (type === 'boolean') return value === true ? 'true' : 'false';
  if (type === 'undefined') return 'undefined';
  if (type === 'bigint') return `${(value as bigint).toString()}n`;
  if (type === 'function') return '[function]';
  if (type === 'symbol') return '[symbol]';
  if (type === 'object') {
    const obj = value as object;
    if (seen.has(obj)) return '[circular]';
    seen.add(obj);
    let result: string;
    if (Array.isArray(obj)) {
      const items: string[] = [];
      for (const item of obj as unknown[]) {
        items.push(stableStringify(item, seen));
      }
      result = `[${items.join(',')}]`;
    } else {
      const record = obj as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const entries: string[] = [];
      for (const key of keys) {
        entries.push(
          `${JSON.stringify(key)}:${stableStringify(record[key], seen)}`,
        );
      }
      result = `{${entries.join(',')}}`;
    }
    seen.delete(obj);
    return result;
  }
  return String(value);
}

function hashSchema(schema: Record<string, unknown>): string {
  const text = stableStringify(schema, new WeakSet<object>());
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}${text.length.toString(16)}`;
}

type SchemaRecord = Record<string, unknown>;

function isSchemaRecord(value: unknown): value is SchemaRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwnKey(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function resolveLocalSchemaRef(
  schema: SchemaRecord,
  rootSchema: SchemaRecord,
): SchemaRecord {
  let current = schema;
  let depth = 0;
  while (depth < 32) {
    const ref = current['$ref'];
    if (typeof ref !== 'string' || !ref.startsWith('#/')) break;
    const segments = ref.slice(2).split('/');
    let target: unknown = rootSchema;
    let valid = true;
    for (const rawSegment of segments) {
      let segment: string;
      try {
        segment = decodeURIComponent(rawSegment);
      } catch {
        segment = rawSegment;
      }
      segment = segment.replace(/~1/g, '/').replace(/~0/g, '~');
      if (
        segment === '__proto__' ||
        segment === 'constructor' ||
        segment === 'prototype' ||
        !isSchemaRecord(target) ||
        !hasOwnKey(target, segment)
      ) {
        valid = false;
        break;
      }
      target = target[segment];
    }
    if (!valid || !isSchemaRecord(target)) break;
    const siblings: SchemaRecord = {};
    let hasSiblings = false;
    for (const key of Object.keys(current)) {
      if (key === '$ref') continue;
      Object.defineProperty(siblings, key, {
        value: current[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      hasSiblings = true;
    }
    current = hasSiblings ? { ...target, ...siblings } : target;
    depth += 1;
  }
  return current;
}

function expandConjunctiveSchemas(
  schemas: readonly SchemaRecord[],
  rootSchema: SchemaRecord,
  depth = 0,
): SchemaRecord[] {
  if (depth > 24) return [];
  const out: SchemaRecord[] = [];
  for (const raw of schemas) {
    if (!isSchemaRecord(raw)) continue;
    const resolved = resolveLocalSchemaRef(raw, rootSchema);
    out.push(resolved);
    const allOf = resolved['allOf'];
    if (Array.isArray(allOf)) {
      const nested: SchemaRecord[] = [];
      for (const sub of allOf) {
        if (isSchemaRecord(sub)) nested.push(sub);
      }
      if (nested.length > 0) {
        out.push(...expandConjunctiveSchemas(nested, rootSchema, depth + 1));
      }
    }
  }
  return out;
}

function schemasForProperty(
  schemas: readonly SchemaRecord[],
  key: string,
): SchemaRecord[] {
  const out: SchemaRecord[] = [];
  for (const schema of schemas) {
    let matched = false;
    const properties = schema['properties'];
    if (isSchemaRecord(properties) && hasOwnKey(properties, key)) {
      matched = true;
      const propSchema = properties[key];
      if (isSchemaRecord(propSchema)) out.push(propSchema);
    }
    const patternProperties = schema['patternProperties'];
    if (isSchemaRecord(patternProperties)) {
      for (const pattern of Object.keys(patternProperties)) {
        let regex: RegExp;
        try {
          regex = new RegExp(pattern);
        } catch {
          continue;
        }
        if (!regex.test(key)) continue;
        matched = true;
        const patternSchema = patternProperties[pattern];
        if (isSchemaRecord(patternSchema)) out.push(patternSchema);
      }
    }
    if (!matched) {
      const additional = schema['additionalProperties'];
      if (isSchemaRecord(additional)) out.push(additional);
    }
  }
  return out;
}

function schemasForArrayItem(
  schemas: readonly SchemaRecord[],
  index: number,
): SchemaRecord[] {
  const out: SchemaRecord[] = [];
  for (const schema of schemas) {
    const prefixItems = schema['prefixItems'];
    if (Array.isArray(prefixItems) && index >= 0 && index < prefixItems.length) {
      const item = prefixItems[index];
      if (isSchemaRecord(item)) {
        out.push(item);
        continue;
      }
    }
    const items = schema['items'];
    if (Array.isArray(items)) {
      if (index >= 0 && index < items.length) {
        const item = items[index];
        if (isSchemaRecord(item)) out.push(item);
      } else {
        const additional = schema['additionalItems'];
        if (isSchemaRecord(additional)) out.push(additional);
      }
    } else if (isSchemaRecord(items)) {
      out.push(items);
    }
  }
  return out;
}

function bigIntMatchesSchemaValue(raw: string, schemaValue: unknown): boolean {
  let value: bigint;
  try {
    value = BigInt(raw);
  } catch {
    return false;
  }
  if (typeof schemaValue === 'bigint') return value === schemaValue;
  if (typeof schemaValue === 'number') {
    if (!Number.isFinite(schemaValue) || !Number.isInteger(schemaValue)) {
      return false;
    }
    try {
      return value === BigInt(schemaValue);
    } catch {
      return false;
    }
  }
  if (
    isSchemaRecord(schemaValue) &&
    typeof schemaValue['rawJSON'] === 'string'
  ) {
    try {
      return value === BigInt(schemaValue['rawJSON']);
    } catch {
      return false;
    }
  }
  return false;
}

function exactJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'bigint') {
    if (!Number.isFinite(a) || !Number.isInteger(a)) return false;
    return BigInt(a) === b;
  }
  if (typeof a === 'bigint' && typeof b === 'number') {
    if (!Number.isFinite(b) || !Number.isInteger(b)) return false;
    return a === BigInt(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!exactJsonValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (
    typeof a === 'object' &&
    a !== null &&
    !Array.isArray(a) &&
    typeof b === 'object' &&
    b !== null &&
    !Array.isArray(b)
  ) {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!hasOwnKey(b, key)) return false;
      if (
        !exactJsonValuesEqual(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        )
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function primitiveUniqueKey(value: unknown): string | undefined {
  if (value === null) return 'n:null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'b:1' : 'b:0';
    case 'string':
      return `s:${value}`;
    case 'bigint':
      return `i:${value.toString()}`;
    case 'number':
      if (Number.isFinite(value) && Number.isInteger(value)) {
        return `i:${BigInt(value).toString()}`;
      }
      return `d:${Object.is(value, -0) ? '0' : String(value)}`;
    default:
      return undefined;
  }
}

function isJsonArrayValueUnique(reader: DocReader, nodeId: NodeId): boolean {
  const materialized = materializeJsonValue(reader, nodeId);
  if (!Array.isArray(materialized)) return true;
  const seenPrimitives = new Set<string>();
  const containers: unknown[] = [];
  for (let i = 0; i < materialized.length; i++) {
    const item = materialized[i];
    const primKey = primitiveUniqueKey(item);
    if (primKey !== undefined) {
      if (seenPrimitives.has(primKey)) return false;
      seenPrimitives.add(primKey);
    } else {
      for (let j = 0; j < containers.length; j++) {
        if (exactJsonValuesEqual(containers[j], item)) return false;
      }
      containers.push(item);
    }
  }
  return true;
}

function collectBigIntPrecisionIssues(
  reader: DocReader,
  startId: NodeId,
  schema: SchemaRecord,
  addIssue: (issue: SchemaValidationIssue) => void,
): void {
  const visit = (
    nodeId: NodeId,
    schemas: readonly SchemaRecord[],
    depth: number,
  ): void => {
    if (
      depth > 128 ||
      nodeId === NONE_ID ||
      !reader.exists(nodeId) ||
      schemas.length === 0
    ) {
      return;
    }
    const expanded = expandConjunctiveSchemas(schemas, schema);
    if (expanded.length === 0) return;

    if (
      reader.kind(nodeId) === NodeKind.Scalar &&
      reader.subKind(nodeId) === ScalarSubKind.BigInt
    ) {
      const raw = readJsonNumberRaw(reader, nodeId);
      const instancePath = computeJsonPointer(reader, nodeId);
      for (const record of expanded) {
        if (
          hasOwnKey(record, 'const') &&
          !bigIntMatchesSchemaValue(raw, record['const'])
        ) {
          const allowed = record['const'];
          addIssue({
            nodeId,
            severity: 'error',
            message: `Value must equal ${describeValue(allowed)}`,
            code: 'const',
            allowedValues: [allowed],
            instancePath,
          });
        }
        const enumValues = record['enum'];
        if (
          Array.isArray(enumValues) &&
          !enumValues.some((candidate) =>
            bigIntMatchesSchemaValue(raw, candidate),
          )
        ) {
          const allowedValues = (enumValues as unknown[]).slice();
          addIssue({
            nodeId,
            severity: 'error',
            message: `Value must be one of: ${allowedValues
              .map(describeValue)
              .join(', ')}`,
            code: 'enum',
            allowedValues,
            instancePath,
          });
        }
      }
    }

    if (isJsonObject(reader, nodeId)) {
      const valueSchemasByKey = new Map<string, SchemaRecord[]>();
      for (const pair of mappingPairsOf(reader, nodeId)) {
        let childSchemas = valueSchemasByKey.get(pair.key);
        if (childSchemas === undefined) {
          childSchemas = schemasForProperty(expanded, pair.key);
          valueSchemasByKey.set(pair.key, childSchemas);
        }
        if (childSchemas.length > 0) {
          visit(pair.valueId, childSchemas, depth + 1);
        }
      }
    } else if (isJsonArray(reader, nodeId)) {
      let index = 0;
      for (const childId of reader.childrenOf(nodeId)) {
        const childSchemas = schemasForArrayItem(expanded, index);
        if (childSchemas.length > 0) {
          visit(childId, childSchemas, depth + 1);
        }
        index += 1;
      }
    }
  };

  if (startId !== NONE_ID && reader.exists(startId)) {
    visit(startId, [schema], 0);
  }
}

interface WeakCacheEntry {
  readonly hash: string;
  readonly validate: ValidateFunction;
}

export interface JsonSchemaValidatorOptions {
  readonly maxCacheEntries?: number;
}

export class JsonSchemaValidator {
  private readonly maxCacheEntries: number;
  private readonly lru = new Map<string, ValidateFunction>();
  private weakCache = new WeakMap<Record<string, unknown>, WeakCacheEntry>();

  constructor(options?: JsonSchemaValidatorOptions) {
    const requested = options?.maxCacheEntries ?? 64;
    this.maxCacheEntries = Number.isFinite(requested)
      ? Math.max(0, Math.floor(requested))
      : 64;
  }

  clearCache(): void {
    this.lru.clear();
    this.weakCache = new WeakMap<Record<string, unknown>, WeakCacheEntry>();
  }

  compile(schema: Record<string, unknown>): ValidateFunction {
    const identityHit = this.weakCache.get(schema);
    if (identityHit !== undefined) {
      return identityHit.validate;
    }

    const draft = detectJsonSchemaDraft(schema);
    const hash = hashSchema(schema);
    const cacheKey = `${draft}:${hash}`;
    const lruHit = this.lru.get(cacheKey);
    if (lruHit !== undefined) {
      this.lru.delete(cacheKey);
      this.lru.set(cacheKey, lruHit);
      this.weakCache.set(schema, { hash, validate: lruHit });
      return lruHit;
    }

    const prepared = normalizeSchemaForDraft(schema, draft);
    const ajv = getAjvInstance(draft);
    const id = prepared['$id'];
    if (typeof id === 'string' && id.length > 0) {
      ajv.removeSchema(id);
    }
    const validate = ajv.compile(prepared);

    this.lru.set(cacheKey, validate);
    while (this.lru.size > this.maxCacheEntries) {
      const oldest = this.lru.keys().next();
      if (oldest.done === true) break;
      this.lru.delete(oldest.value);
    }
    this.weakCache.set(schema, { hash, validate });
    return validate;
  }

  validateDocument(
    reader: DocReader,
    schema: Record<string, unknown>,
    rootId?: NodeId,
  ): readonly SchemaValidationIssue[] {
    const startId = rootId ?? reader.rootId;
    if (startId === NONE_ID || !reader.exists(startId)) return [];

    let hasBigInt = false;
    const data = materializeJsonValue(reader, startId, {
      bigIntMode: 'number',
      onBigInt: () => {
        hasBigInt = true;
      },
    });
    let validate: ValidateFunction;
    try {
      validate = this.compile(schema);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [
        {
          nodeId: startId,
          severity: 'warning',
          message: `Failed to compile JSON Schema: ${detail}`,
          code: 'schema-compile-error',
        },
      ];
    }

    let ajvErrors: readonly ErrorObject[] = [];
    try {
      const valid = validate(data);
      if (!valid && validate.errors !== null && validate.errors !== undefined) {
        ajvErrors = validate.errors;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [
        {
          nodeId: startId,
          severity: 'warning',
          message: `Failed to evaluate JSON Schema: ${detail}`,
          code: 'schema-validation-error',
        },
      ];
    }

    const issues: SchemaValidationIssue[] = [];
    const seen = new Set<string>();
    const addIssue = (issue: SchemaValidationIssue): void => {
      const dedupeKey = `${issue.nodeId}\u0000${issue.code}\u0000${issue.message}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      issues.push(issue);
    };

    for (const err of ajvErrors) {
      const nodeId = resolveErrorNodeId(reader, err, startId);
      if (
        hasBigInt &&
        err.keyword === 'uniqueItems' &&
        nodeId !== NONE_ID &&
        isJsonArray(reader, nodeId) &&
        isJsonArrayValueUnique(reader, nodeId)
      ) {
        // Ajv compares IEEE-754 numbers; distinct 64-bit BigInt literals may
        // collapse to the same double. Skip false duplicate reports.
        continue;
      }
      const message = formatValidationMessage(err);
      const code = err.keyword;

      const params = err.params as Record<string, unknown>;
      const missingProperty = params['missingProperty'];
      const missingKey: string | undefined =
        err.keyword === 'required' && typeof missingProperty === 'string'
          ? missingProperty
          : undefined;
      const additionalProperty = params['additionalProperty'];
      const additionalKey: string | undefined =
        err.keyword === 'additionalProperties' &&
        typeof additionalProperty === 'string'
          ? additionalProperty
          : undefined;

      let allowedValues: readonly unknown[] | undefined;
      const rawAllowedValues = params['allowedValues'];
      if (err.keyword === 'enum' && Array.isArray(rawAllowedValues)) {
        allowedValues = (rawAllowedValues as unknown[]).slice();
      } else if (
        err.keyword === 'const' &&
        Object.prototype.hasOwnProperty.call(params, 'allowedValue')
      ) {
        allowedValues = [params['allowedValue']];
      }

      let expectedType: string | undefined;
      if (err.keyword === 'type') {
        const rawType = params['type'];
        if (typeof rawType === 'string') {
          expectedType = rawType;
        } else if (Array.isArray(rawType)) {
          const joined = rawType
            .filter((item): item is string => typeof item === 'string')
            .join(' | ');
          if (joined.length > 0) expectedType = joined;
        }
      }

      addIssue({
        nodeId,
        severity: 'error',
        message,
        code,
        instancePath: err.instancePath,
        ...(missingKey !== undefined ? { missingKey } : {}),
        ...(additionalKey !== undefined ? { additionalKey } : {}),
        ...(allowedValues !== undefined ? { allowedValues } : {}),
        ...(expectedType !== undefined ? { expectedType } : {}),
      });
    }

    if (hasBigInt) {
      collectBigIntPrecisionIssues(reader, startId, schema, addIssue);
    }
    return issues;
  }
}

// ---------------------------------------------------------------------------
// Error node resolution & human-readable messages
// ---------------------------------------------------------------------------

function resolveWithPointerFallback(
  reader: DocReader,
  pointer: string,
  startId: NodeId,
): NodeId {
  const direct = resolveNodeByJsonPointer(reader, pointer, startId);
  if (direct !== NONE_ID) return direct;

  let normalized = pointer;
  if (normalized.startsWith('#')) normalized = normalized.slice(1);
  if (!normalized.startsWith('/')) return startId;

  const segments = normalized.slice(1).split('/');
  while (segments.length > 0) {
    segments.pop();
    if (segments.length === 0) return startId;
    const candidate = resolveNodeByJsonPointer(
      reader,
      `/${segments.join('/')}`,
      startId,
    );
    if (candidate !== NONE_ID) return candidate;
  }
  return startId;
}

function resolveMappingParent(
  reader: DocReader,
  pointer: string,
  startId: NodeId,
): NodeId {
  let node = resolveWithPointerFallback(reader, pointer, startId);
  let guard = 0;
  while (node !== NONE_ID && node !== startId && guard++ < 100_000) {
    if (isJsonObject(reader, node)) return node;
    const parent = reader.parent(node);
    if (parent === NONE_ID) break;
    node = parent;
  }
  return node === NONE_ID ? startId : node;
}

function resolveErrorNodeId(
  reader: DocReader,
  err: ErrorObject,
  startId: NodeId,
): NodeId {
  const params = err.params as Record<string, unknown>;
  if (err.keyword === 'required') {
    return resolveMappingParent(reader, err.instancePath, startId);
  }
  if (err.keyword === 'additionalProperties') {
    const extra = params['additionalProperty'];
    if (typeof extra === 'string') {
      const extraPointer = `${err.instancePath}/${escapeJsonPointerToken(extra)}`;
      const extraNode = resolveNodeByJsonPointer(reader, extraPointer, startId);
      if (extraNode !== NONE_ID) return extraNode;
    }
    return resolveWithPointerFallback(reader, err.instancePath, startId);
  }
  return resolveWithPointerFallback(reader, err.instancePath, startId);
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === undefined) return 'undefined';
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

function formatValidationMessage(err: ErrorObject): string {
  const params = err.params as Record<string, unknown>;
  switch (err.keyword) {
    case 'required': {
      const prop = params['missingProperty'];
      if (typeof prop === 'string') {
        return `Missing required property ${JSON.stringify(prop)}`;
      }
      return err.message ?? 'Missing required property';
    }
    case 'type': {
      const expected = params['type'];
      if (typeof expected === 'string') {
        return `Expected type ${expected}`;
      }
      if (Array.isArray(expected)) {
        const list = expected.map((item) => String(item)).join(' or ');
        if (list.length > 0) return `Expected type ${list}`;
      }
      return err.message ?? 'Value has the wrong type';
    }
    case 'enum': {
      const allowed = params['allowedValues'];
      if (Array.isArray(allowed)) {
        return `Value must be one of: ${allowed.map(describeValue).join(', ')}`;
      }
      return err.message ?? 'Value must be one of the allowed values';
    }
    case 'const':
      return `Value must equal ${describeValue(params['allowedValue'])}`;
    case 'format': {
      const format = params['format'];
      if (typeof format === 'string') {
        return `Value must match format ${JSON.stringify(format)}`;
      }
      return err.message ?? 'Value has an invalid format';
    }
    case 'minimum':
      return `Value must be >= ${String(params['limit'])}`;
    case 'maximum':
      return `Value must be <= ${String(params['limit'])}`;
    case 'exclusiveMinimum':
      return `Value must be > ${String(params['limit'])}`;
    case 'exclusiveMaximum':
      return `Value must be < ${String(params['limit'])}`;
    case 'minLength':
      return `String must be at least ${String(params['limit'])} characters long`;
    case 'maxLength':
      return `String must be at most ${String(params['limit'])} characters long`;
    case 'minItems':
      return `Array must contain at least ${String(params['limit'])} items`;
    case 'maxItems':
      return `Array must contain at most ${String(params['limit'])} items`;
    case 'pattern': {
      const pattern = params['pattern'];
      if (typeof pattern === 'string') {
        return `String must match pattern ${JSON.stringify(pattern)}`;
      }
      return err.message ?? 'String does not match the required pattern';
    }
    case 'additionalProperties': {
      const extra = params['additionalProperty'];
      if (typeof extra === 'string') {
        return `Additional property ${JSON.stringify(extra)} is not allowed`;
      }
      return err.message ?? 'Additional properties are not allowed';
    }
    case 'oneOf':
      return 'Value must match exactly one schema in oneOf';
    case 'anyOf':
      return 'Value must match at least one schema in anyOf';
    default:
      if (err.message !== undefined && err.message.length > 0) {
        return err.message;
      }
      return `Value failed ${JSON.stringify(err.keyword)} validation`;
  }
}
