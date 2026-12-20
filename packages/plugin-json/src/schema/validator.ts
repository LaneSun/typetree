import {
  NONE_ID,
  type DocReader,
  type NodeId,
} from '@typetree/core';
import AjvDefault from 'ajv';
import Ajv2020Default from 'ajv/dist/2020.js';
import Ajv2019Default from 'ajv/dist/2019.js';
import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import {
  isJsonArray,
  isJsonObject,
  mappingPairsOf,
  materializeJsonValue,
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

    const data = materializeJsonValue(reader, startId);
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

    let valid: boolean;
    try {
      valid = validate(data);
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

    if (valid || validate.errors === null || validate.errors === undefined) {
      return [];
    }
    if (validate.errors.length === 0) return [];

    const issues: SchemaValidationIssue[] = [];
    const seen = new Set<string>();
    for (const err of validate.errors) {
      const nodeId = resolveErrorNodeId(reader, err, startId);
      const message = formatValidationMessage(err);
      const code = err.keyword;
      const dedupeKey = `${nodeId}\u0000${code}\u0000${message}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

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

      issues.push({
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
