import { RESERVED_KEYS } from '../constants';
import { OperationError } from './errors';
import { stringifyExactJson } from './json';
import { isSafeNumericTarget, isValueScalar, isValueTarget, scalarIdentity, valueTargetToRaw, type ValueScalar, type ValueTarget } from './property-value';
import { isNotePath, isVaultPath, validateScope, type ScopeCondition, type ScopeQuery } from './scope';
import { isTypeCompatible } from './type-config';

export type StandardExpectedType =
  | 'any' | 'text' | 'number' | 'checkbox' | 'list' | 'date' | 'datetime';

export const STANDARD_EXPECTED_TYPES: readonly StandardExpectedType[] = [
  'any', 'text', 'number', 'checkbox', 'list', 'date', 'datetime',
];

export interface StandardScope {
  base: ScopeQuery['base'];
  conditions: readonly ScopeCondition[];
}

export interface StandardFieldRule {
  id: string;
  key: string;
  required: boolean;
  expectedType: StandardExpectedType;
  allowedValues?: readonly ValueScalar[];
  defaultValue?: ValueTarget;
  legacyKeys?: readonly string[];
}

export interface MetadataStandard {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  scope: StandardScope;
  fields: readonly StandardFieldRule[];
  createdAt: number;
  updatedAt: number;
}

export type AuditIssueKind =
  | 'missing-required'
  | 'type-mismatch'
  | 'nonstandard-key'
  | 'value-not-allowed';

export const AUDIT_ISSUE_KINDS: readonly AuditIssueKind[] = [
  'missing-required', 'type-mismatch', 'nonstandard-key', 'value-not-allowed',
];

export interface AuditException {
  id: string;
  standardId: string;
  notePath: string;
  fieldKey: string;
  issueKind: AuditIssueKind;
  legacyKey?: string;
  reason?: string;
  createdAt: number;
}

export const STANDARDS_SCHEMA_VERSION = 1;

export interface StandardsDocumentV1 {
  schemaVersion: 1;
  standards: MetadataStandard[];
  exceptions: AuditException[];
}

export type LoadedStandardsDocument =
  | { kind: 'ready'; document: StandardsDocumentV1 }
  | { kind: 'empty' }
  | { kind: 'corrupted'; issue: 'standards-corrupted' | 'standards-unsupported'; detail?: string };

export function standardToScopeQuery(scope: StandardScope): ScopeQuery {
  return {
    base: structuredClone(scope.base),
    conditions: structuredClone(scope.conditions),
    manuallyExcludedPaths: [],
  };
}

export function normalizeDeclaredType(declared: string): StandardExpectedType | null {
  if (declared === 'multitext' || declared === 'list') return 'list';
  if (declared === 'text' || declared === 'number' || declared === 'checkbox' || declared === 'date' || declared === 'datetime') {
    return declared;
  }
  return null;
}

function isExpectedType(value: unknown): value is StandardExpectedType {
  return typeof value === 'string' && STANDARD_EXPECTED_TYPES.includes(value as StandardExpectedType);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidFieldKey(key: unknown): key is string {
  return typeof key === 'string' && key.trim().length > 0 && key === key.trim() && !RESERVED_KEYS.has(key.toLowerCase());
}

function validateAllowedForType(expectedType: StandardExpectedType, scalar: ValueScalar): boolean {
  if (expectedType === 'any' || expectedType === 'list') return true;
  if (expectedType === 'text') return scalar.type === 'text';
  if (expectedType === 'number') return scalar.type === 'number';
  if (expectedType === 'checkbox') return scalar.type === 'boolean';
  return scalar.type === 'text' && isTypeCompatible(expectedType, scalar.value);
}

function validateDefaultValue(
  expectedType: StandardExpectedType,
  required: boolean,
  defaultValue: unknown,
  allowedSet: ReadonlySet<string> | null,
): ValueTarget {
  if (!isValueTarget(defaultValue)) throw new OperationError('standard-default-invalid');
  if (defaultValue.type === 'list') {
    if (defaultValue.value.some(item => item.type === 'number' && !isSafeNumericTarget(item.value))) {
      throw new OperationError('standard-default-invalid');
    }
    if (required && defaultValue.value.length === 0) throw new OperationError('standard-default-invalid');
  } else if (defaultValue.type === 'number' && !isSafeNumericTarget(defaultValue.value)) {
    throw new OperationError('standard-default-invalid');
  } else if (required && defaultValue.type === 'text' && defaultValue.value.trim().length === 0) {
    throw new OperationError('standard-default-invalid');
  }
  const raw = valueTargetToRaw(defaultValue);
  if (expectedType !== 'any' && !isTypeCompatible(expectedType, raw)) {
    throw new OperationError('standard-default-invalid');
  }
  if (allowedSet) {
    if (defaultValue.type === 'list') {
      if (defaultValue.value.some(item => !allowedSet.has(scalarIdentity(item)))) {
        throw new OperationError('standard-default-invalid');
      }
    } else if (!allowedSet.has(scalarIdentity(defaultValue))) {
      throw new OperationError('standard-default-invalid');
    }
  }
  return structuredClone(defaultValue);
}

export function validateStandardScope(
  scope: StandardScope,
  folders: readonly string[],
  strictFolders = true,
): StandardScope {
  if (!isPlainObject(scope) || !isPlainObject(scope.base) || !Array.isArray(scope.conditions)) {
    throw new OperationError('standard-invalid');
  }
  let base: ScopeQuery['base'];
  if (scope.base.kind === 'all') {
    base = { kind: 'all' };
  } else if (scope.base.kind === 'folder') {
    if (typeof scope.base.path !== 'string' || typeof scope.base.includeSubfolders !== 'boolean') {
      throw new OperationError('standard-invalid');
    }
    const cleanPath = scope.base.path.replace(/\/$/, '');
    if (!isVaultPath(cleanPath)) throw new OperationError('standard-invalid');
    if (strictFolders && !folders.includes(cleanPath)) throw new OperationError('standard-invalid');
    base = { kind: 'folder', path: cleanPath, includeSubfolders: scope.base.includeSubfolders };
  } else {
    throw new OperationError('standard-invalid');
  }
  // Reuse condition validation via validateScope using a known-good 'all' base.
  const validatedConditions = validateScope({ base: { kind: 'all' }, conditions: scope.conditions, manuallyExcludedPaths: [] }, folders).conditions;
  return { base, conditions: validatedConditions };
}

export function validateStandard(
  candidate: MetadataStandard,
  folders: readonly string[],
  options: { strictFolders?: boolean } = {},
): MetadataStandard {
  const strictFolders = options.strictFolders ?? true;
  if (!isPlainObject(candidate)) throw new OperationError('standard-invalid');
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) throw new OperationError('standard-invalid');
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) throw new OperationError('standard-invalid');
  if (candidate.description !== undefined && typeof candidate.description !== 'string') throw new OperationError('standard-invalid');
  if (typeof candidate.enabled !== 'boolean') throw new OperationError('standard-invalid');
  if (typeof candidate.createdAt !== 'number' || !Number.isFinite(candidate.createdAt)) throw new OperationError('standard-invalid');
  if (typeof candidate.updatedAt !== 'number' || !Number.isFinite(candidate.updatedAt)) throw new OperationError('standard-invalid');
  if (!Array.isArray(candidate.fields) || candidate.fields.length === 0) throw new OperationError('standard-invalid');

  const scope = validateStandardScope(candidate.scope, folders, strictFolders);

  const ruleIds = new Set<string>();
  const canonicalKeys = new Set<string>();
  const legacyExactSeen = new Set<string>();
  const validatedFields: StandardFieldRule[] = [];

  for (const rawRule of candidate.fields) {
    if (!isPlainObject(rawRule)) throw new OperationError('standard-invalid');
    if (typeof rawRule.id !== 'string' || !rawRule.id || ruleIds.has(rawRule.id)) throw new OperationError('standard-invalid');
    ruleIds.add(rawRule.id);

    if (!isValidFieldKey(rawRule.key)) throw new OperationError('standard-invalid');
    const lowerKey = rawRule.key.toLowerCase();
    if (canonicalKeys.has(lowerKey)) throw new OperationError('standard-duplicate-key');
    canonicalKeys.add(lowerKey);

    if (typeof rawRule.required !== 'boolean') throw new OperationError('standard-invalid');
    if (!isExpectedType(rawRule.expectedType)) throw new OperationError('standard-invalid');
    const expectedType = rawRule.expectedType;

    let allowedValues: ValueScalar[] | undefined;
    let allowedSet: Set<string> | null = null;
    if (rawRule.allowedValues !== undefined) {
      if (!Array.isArray(rawRule.allowedValues)) throw new OperationError('standard-invalid');
      if (rawRule.allowedValues.length > 0) {
        allowedValues = [];
        allowedSet = new Set<string>();
        for (const item of rawRule.allowedValues) {
          if (!isValueScalar(item)) throw new OperationError('standard-invalid');
          if (item.type === 'number' && !isSafeNumericTarget(item.value)) throw new OperationError('standard-invalid');
          if (!validateAllowedForType(expectedType, item)) throw new OperationError('standard-invalid');
          const id = scalarIdentity(item);
          if (allowedSet.has(id)) throw new OperationError('standard-invalid');
          allowedSet.add(id);
          allowedValues.push(structuredClone(item));
        }
      }
    }

    const defaultValue = rawRule.defaultValue !== undefined
      ? validateDefaultValue(expectedType, rawRule.required, rawRule.defaultValue, allowedSet)
      : undefined;

    let legacyKeys: string[] | undefined;
    if (rawRule.legacyKeys !== undefined) {
      if (!Array.isArray(rawRule.legacyKeys)) throw new OperationError('standard-invalid');
      if (rawRule.legacyKeys.length > 0) {
        legacyKeys = [];
        for (const rawLegacy of rawRule.legacyKeys) {
          if (!isValidFieldKey(rawLegacy)) throw new OperationError('standard-invalid');
          if (rawLegacy.toLowerCase() === lowerKey) throw new OperationError('standard-duplicate-key');
          if (legacyExactSeen.has(rawLegacy)) throw new OperationError('standard-duplicate-key');
          legacyExactSeen.add(rawLegacy);
          legacyKeys.push(rawLegacy);
        }
      }
    }

    validatedFields.push({
      id: rawRule.id,
      key: rawRule.key,
      required: rawRule.required,
      expectedType,
      ...(allowedValues ? { allowedValues } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(legacyKeys ? { legacyKeys } : {}),
    });
  }

  // Ensure no legacyKey collides with any canonical key (case-insensitive) in the same standard.
  for (const field of validatedFields) {
    for (const legacyKey of field.legacyKeys ?? []) {
      if (canonicalKeys.has(legacyKey.toLowerCase())) throw new OperationError('standard-duplicate-key');
    }
  }

  return {
    id: candidate.id,
    name: candidate.name.trim(),
    ...(candidate.description !== undefined && candidate.description.trim() ? { description: candidate.description } : {}),
    enabled: candidate.enabled,
    scope,
    fields: validatedFields,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

export function validateException(candidate: AuditException): AuditException {
  if (!isPlainObject(candidate)) throw new OperationError('standard-invalid');
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) throw new OperationError('standard-invalid');
  if (typeof candidate.standardId !== 'string' || !candidate.standardId.trim()) throw new OperationError('standard-invalid');
  if (typeof candidate.notePath !== 'string' || !isNotePath(candidate.notePath)) throw new OperationError('standard-invalid');
  if (typeof candidate.fieldKey !== 'string' || !candidate.fieldKey.trim()) throw new OperationError('standard-invalid');
  if (!AUDIT_ISSUE_KINDS.includes(candidate.issueKind)) throw new OperationError('standard-invalid');
  if (candidate.issueKind === 'nonstandard-key') {
    if (typeof candidate.legacyKey !== 'string' || !candidate.legacyKey.trim()) throw new OperationError('standard-invalid');
  } else if (candidate.legacyKey !== undefined) {
    throw new OperationError('standard-invalid');
  }
  if (candidate.reason !== undefined && typeof candidate.reason !== 'string') throw new OperationError('standard-invalid');
  if (typeof candidate.createdAt !== 'number' || !Number.isFinite(candidate.createdAt)) throw new OperationError('standard-invalid');

  return {
    id: candidate.id,
    standardId: candidate.standardId,
    notePath: candidate.notePath,
    fieldKey: candidate.fieldKey,
    issueKind: candidate.issueKind,
    ...(candidate.legacyKey !== undefined ? { legacyKey: candidate.legacyKey } : {}),
    ...(candidate.reason !== undefined && candidate.reason.trim() ? { reason: candidate.reason.trim() } : {}),
    createdAt: candidate.createdAt,
  };
}

export function exceptionMatchKey(parts: {
  standardId: string;
  notePath: string;
  fieldKey: string;
  issueKind: AuditIssueKind;
  legacyKey?: string;
}): string {
  return JSON.stringify([
    parts.standardId,
    parts.notePath,
    parts.fieldKey,
    parts.issueKind,
    parts.issueKind === 'nonstandard-key' ? (parts.legacyKey ?? '') : '',
  ]);
}

export function decodeStandardsDocument(raw: string | null): LoadedStandardsDocument {
  if (raw === null) return { kind: 'empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { kind: 'corrupted', issue: 'standards-corrupted', detail: error instanceof Error ? error.message : 'parse' };
  }
  if (!isPlainObject(parsed) || typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion)) {
    return { kind: 'corrupted', issue: 'standards-corrupted' };
  }
  if (parsed.schemaVersion > STANDARDS_SCHEMA_VERSION) {
    return { kind: 'corrupted', issue: 'standards-unsupported' };
  }
  if (parsed.schemaVersion < 1 || !Array.isArray(parsed.standards) || !Array.isArray(parsed.exceptions)) {
    return { kind: 'corrupted', issue: 'standards-corrupted' };
  }
  try {
    const standardIds = new Set<string>();
    const standards: MetadataStandard[] = [];
    for (const item of parsed.standards) {
      const validated = validateStandard(item as MetadataStandard, [], { strictFolders: false });
      if (standardIds.has(validated.id)) return { kind: 'corrupted', issue: 'standards-corrupted' };
      standardIds.add(validated.id);
      standards.push(validated);
    }
    const exceptionIds = new Set<string>();
    const exceptionKeys = new Set<string>();
    const exceptions: AuditException[] = [];
    for (const item of parsed.exceptions) {
      const validated = validateException(item as AuditException);
      if (exceptionIds.has(validated.id)) return { kind: 'corrupted', issue: 'standards-corrupted' };
      const key = exceptionMatchKey(validated);
      if (exceptionKeys.has(key)) return { kind: 'corrupted', issue: 'standards-corrupted' };
      exceptionIds.add(validated.id);
      exceptionKeys.add(key);
      exceptions.push(validated);
    }
    return {
      kind: 'ready',
      document: {
        schemaVersion: 1,
        standards,
        exceptions,
      },
    };
  } catch {
    return { kind: 'corrupted', issue: 'standards-corrupted' };
  }
}

export function encodeStandardsDocument(document: StandardsDocumentV1): string {
  return stringifyExactJson(document);
}
