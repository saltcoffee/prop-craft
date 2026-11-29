import type { FileMeta } from './models';
import {
  actualValueType,
  classifyField,
  scalarFromRaw,
  scalarIdentity,
  type ActualValueType,
  type FieldState,
  type ValueScalar,
  type ValueTarget,
} from './property-value';
import { hasOwn } from './scope';
import {
  exceptionMatchKey,
  normalizeDeclaredType,
  type AuditException,
  type AuditIssueKind,
  type MetadataStandard,
  type StandardExpectedType,
} from './standard';
import { isTypeCompatible, type TypeDeclarations } from './type-config';
import { detectNoteConflicts, type StandardConflictEntry, type StandardConflictReason } from './audit-conflict';

export type { StandardConflictEntry, StandardConflictReason };

export type UncheckableReason =
  | 'frontmatter-invalid'
  | 'metadata-stale'
  | 'tags-incomplete';

export interface ScopeWarning {
  standardId: string;
  standardName: string;
  reason: 'folder-missing';
  folderPath: string;
}

export interface AuditIssue {
  id: string;
  kind: AuditIssueKind;
  standardId: string;
  standardName: string;
  notePath: string;
  fieldKey: string;
  fieldState: FieldState;
  actualType?: ActualValueType;
  currentValue?: unknown;
  expectedType: StandardExpectedType;
  declaredTypeConflict?: string;
  legacyKey?: string;
  targetAlreadyExists?: boolean;
  disallowedValues?: readonly unknown[];
  allowedValues?: readonly ValueScalar[];
  defaultValue?: ValueTarget;
  repairable: boolean;
  reasonCode: string;
}

export interface UncheckableEntry {
  notePath: string;
  standardIds: readonly string[];
  reason: UncheckableReason;
}

export interface DeclarationWarning {
  standardId: string;
  standardName: string;
  fieldKey: string;
  expectedType: Exclude<StandardExpectedType, 'any'>;
  declaredType: string;
}

export interface SuppressedAuditIssue {
  issue: AuditIssue;
  exception: AuditException;
}

export interface AuditReport {
  requestId: number;
  snapshotRevision: number;
  settingsFingerprint: string;
  standardsRevision: number;
  generatedAt: number;
  auditedStandardIds: readonly string[];
  matchedNoteCounts: ReadonlyMap<string, number>;
  matchedNoteCount: number;
  passedNoteCount: number;
  exemptedNoteCount: number;
  issues: readonly AuditIssue[];
  suppressedIssues: readonly SuppressedAuditIssue[];
  uncheckable: readonly UncheckableEntry[];
  conflicts: readonly StandardConflictEntry[];
  declarationWarnings: readonly DeclarationWarning[];
  scopeWarnings: readonly ScopeWarning[];
}

export function canOfferTypeConversion(expectedType: StandardExpectedType, raw: unknown): boolean {
  const actual = actualValueType(raw);
  if (expectedType === 'number' || expectedType === 'date' || expectedType === 'datetime') {
    return actual === 'text';
  }
  if (expectedType === 'list') {
    return actual === 'text' || actual === 'number' || actual === 'boolean';
  }
  return false;
}

export function collectDeclarationWarnings(
  standards: readonly MetadataStandard[],
  declarations: TypeDeclarations,
): DeclarationWarning[] {
  if (declarations.kind !== 'ready') return [];
  const warnings: DeclarationWarning[] = [];
  for (const standard of standards) {
    for (const rule of standard.fields) {
      if (rule.expectedType === 'any') continue;
      const declared = declarations.declarations.get(rule.key.toLowerCase());
      if (!declared) continue;
      const normalized = normalizeDeclaredType(declared);
      if (normalized !== rule.expectedType) {
        warnings.push({
          standardId: standard.id,
          standardName: standard.name,
          fieldKey: rule.key,
          expectedType: rule.expectedType,
          declaredType: declared,
        });
      }
    }
  }
  return warnings;
}

export function buildDeclarationConflictMap(warnings: readonly DeclarationWarning[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const warning of warnings) {
    map.set(`${warning.standardId}::${warning.fieldKey.toLowerCase()}`, warning.declaredType);
  }
  return map;
}

export interface NoteAuditOutcome {
  conflicts: StandardConflictEntry[];
  issues: AuditIssue[];
}

export function evaluateNoteAgainstStandards(
  file: FileMeta,
  standards: readonly MetadataStandard[],
  declarationConflictMap: ReadonlyMap<string, string>,
  overlappingStandards: readonly MetadataStandard[] = [],
): NoteAuditOutcome {
  const conflictStandards = overlappingStandards.length > 0 ? [...standards, ...overlappingStandards] : standards;
  const { conflicts, conflictedLowerKeys, conflictedLegacyLowerKeys } = detectNoteConflicts(file.path, conflictStandards);
  const issues: AuditIssue[] = [];
  const fm = file.rawFrontmatter;

  for (const standard of standards) {
    for (const rule of standard.fields) {
      const lowerKey = rule.key.toLowerCase();
      if (conflictedLowerKeys.has(lowerKey)) continue;

      const subject = { standardId: standard.id, notePath: file.path, fieldKey: rule.key };
      const declaredConflict = declarationConflictMap.get(`${standard.id}::${lowerKey}`);

      for (const legacyKey of rule.legacyKeys ?? []) {
        if (conflictedLegacyLowerKeys.has(legacyKey.toLowerCase())) continue;
        if (hasOwn(fm, legacyKey)) {
          const legacyRaw = fm[legacyKey];
          issues.push({
            id: exceptionMatchKey({ ...subject, issueKind: 'nonstandard-key', legacyKey }),
            kind: 'nonstandard-key',
            ...subject,
            standardName: standard.name,
            fieldState: classifyField(fm, legacyKey),
            actualType: actualValueType(legacyRaw),
            currentValue: legacyRaw,
            expectedType: rule.expectedType,
            ...(declaredConflict ? { declaredTypeConflict: declaredConflict } : {}),
            legacyKey,
            targetAlreadyExists: hasOwn(fm, rule.key),
            repairable: true,
            reasonCode: 'audit.reason.nonstandardKey',
          });
        }
      }

      const state = classifyField(fm, rule.key);
      if (state === 'missing' || state === 'null' || state === 'empty-text' || state === 'empty-list') {
        if (rule.required) {
          issues.push({
            id: exceptionMatchKey({ ...subject, issueKind: 'missing-required' }),
            kind: 'missing-required',
            ...subject,
            standardName: standard.name,
            fieldState: state,
            ...(hasOwn(fm, rule.key) ? { actualType: actualValueType(fm[rule.key]), currentValue: fm[rule.key] } : {}),
            expectedType: rule.expectedType,
            ...(declaredConflict ? { declaredTypeConflict: declaredConflict } : {}),
            ...(rule.defaultValue !== undefined ? { defaultValue: rule.defaultValue } : {}),
            repairable: rule.defaultValue !== undefined,
            reasonCode: `audit.reason.${state}`,
          });
        }
        continue;
      }

      if (state === 'whitespace' && rule.required) {
        issues.push({
          id: exceptionMatchKey({ ...subject, issueKind: 'missing-required' }),
          kind: 'missing-required',
          ...subject,
          standardName: standard.name,
          fieldState: state,
          actualType: 'text',
          currentValue: fm[rule.key],
          expectedType: rule.expectedType,
          ...(declaredConflict ? { declaredTypeConflict: declaredConflict } : {}),
          ...(rule.defaultValue !== undefined ? { defaultValue: rule.defaultValue } : {}),
          repairable: rule.defaultValue !== undefined && rule.defaultValue.type !== 'list',
          reasonCode: 'audit.reason.whitespace',
        });
        continue;
      }

      const raw = fm[rule.key];
      const actual = actualValueType(raw);
      if (rule.expectedType !== 'any' && !isTypeCompatible(rule.expectedType, raw)) {
        issues.push({
          id: exceptionMatchKey({ ...subject, issueKind: 'type-mismatch' }),
          kind: 'type-mismatch',
          ...subject,
          standardName: standard.name,
          fieldState: state,
          actualType: actual,
          currentValue: raw,
          expectedType: rule.expectedType,
          ...(declaredConflict ? { declaredTypeConflict: declaredConflict } : {}),
          repairable: canOfferTypeConversion(rule.expectedType, raw),
          reasonCode: 'audit.reason.typeMismatch',
        });
        continue;
      }

      if (rule.allowedValues && rule.allowedValues.length > 0) {
        const allowedSet = new Set(rule.allowedValues.map(scalarIdentity));
        const disallowed: unknown[] = [];
        if (Array.isArray(raw)) {
          for (const item of raw) {
            const scalar = scalarFromRaw(item);
            if (!scalar || !allowedSet.has(scalarIdentity(scalar))) disallowed.push(item);
          }
        } else {
          const scalar = scalarFromRaw(raw);
          if (!scalar || !allowedSet.has(scalarIdentity(scalar))) disallowed.push(raw);
        }
        if (disallowed.length > 0) {
          issues.push({
            id: exceptionMatchKey({ ...subject, issueKind: 'value-not-allowed' }),
            kind: 'value-not-allowed',
            ...subject,
            standardName: standard.name,
            fieldState: state,
            actualType: actual,
            currentValue: raw,
            expectedType: rule.expectedType,
            ...(declaredConflict ? { declaredTypeConflict: declaredConflict } : {}),
            disallowedValues: disallowed,
            allowedValues: rule.allowedValues,
            repairable: disallowed.every(item => scalarFromRaw(item) !== null),
            reasonCode: 'audit.reason.valueNotAllowed',
          });
        }
      }
    }
  }

  return {
    conflicts: overlappingStandards.length > 0
      ? conflicts.filter(conflict => standards.some(standard => conflict.standardIds.includes(standard.id)))
      : conflicts,
    issues,
  };
}

export function buildExceptionLookup(exceptions: readonly AuditException[]): Map<string, AuditException> {
  const map = new Map<string, AuditException>();
  for (const exception of exceptions) {
    map.set(exceptionMatchKey(exception), exception);
  }
  return map;
}

export interface AuditAccumulator {
  addUncheckable(path: string, standardId: string, reason: UncheckableReason): void;
  addMatched(path: string, standard: MetadataStandard): void;
  getMatchedEntries(): Array<[string, MetadataStandard[]]>;
  processNote(path: string, file: FileMeta, noteStandards: readonly MetadataStandard[], overlappingStandards?: readonly MetadataStandard[]): void;
  finalize(meta: {
    requestId: number;
    snapshotRevision: number;
    settingsFingerprint: string;
    standardsRevision: number;
    generatedAt?: number;
    auditedStandardIds: readonly string[];
    declarationWarnings: readonly DeclarationWarning[];
    scopeWarnings: readonly ScopeWarning[];
  }): AuditReport;
}

export function createAuditAccumulator(
  exceptions: readonly AuditException[],
  declarationConflictMap: ReadonlyMap<string, string>,
): AuditAccumulator {
  const exceptionMap = buildExceptionLookup(exceptions);
  const uncheckableMap = new Map<string, { standardIds: Set<string>; reason: UncheckableReason }>();
  const matchedNoteStandards = new Map<string, MetadataStandard[]>();
  const matchedNoteCounts = new Map<string, number>();
  const allMatchedPaths = new Set<string>();
  const issues: AuditIssue[] = [];
  const suppressedIssues: SuppressedAuditIssue[] = [];
  const conflicts: StandardConflictEntry[] = [];
  const notesWithIssues = new Set<string>();
  const notesWithSuppressed = new Set<string>();
  const notesWithConflicts = new Set<string>();
  const countMatch = (path: string, standardId: string) => {
    allMatchedPaths.add(path);
    matchedNoteCounts.set(standardId, (matchedNoteCounts.get(standardId) ?? 0) + 1);
  };

  return {
    addUncheckable(path, standardId, reason) {
      countMatch(path, standardId);
      const entry = uncheckableMap.get(path) ?? { standardIds: new Set<string>(), reason };
      entry.standardIds.add(standardId);
      uncheckableMap.set(path, entry);
    },
    addMatched(path, standard) {
      countMatch(path, standard.id);
      const list = matchedNoteStandards.get(path) ?? [];
      list.push(standard);
      matchedNoteStandards.set(path, list);
    },
    getMatchedEntries() {
      return [...matchedNoteStandards.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    },
    processNote(path, file, noteStandards, overlappingStandards) {
      const uncheckable = uncheckableMap.get(path);
      if (uncheckable) {
        for (const standard of noteStandards) uncheckable.standardIds.add(standard.id);
        return;
      }
      const outcome = evaluateNoteAgainstStandards(file, noteStandards, declarationConflictMap, overlappingStandards);
      for (const conflict of outcome.conflicts) {
        conflicts.push(conflict);
        notesWithConflicts.add(path);
      }
      for (const issue of outcome.issues) {
        const exc = exceptionMap.get(issue.id);
        if (exc) {
          suppressedIssues.push({ issue, exception: exc });
          notesWithSuppressed.add(path);
        } else {
          issues.push(issue);
          notesWithIssues.add(path);
        }
      }
    },
    finalize(meta) {
      let passedNoteCount = 0;
      let exemptedNoteCount = 0;
      for (const path of allMatchedPaths) {
        if (uncheckableMap.has(path) || notesWithConflicts.has(path) || notesWithIssues.has(path)) continue;
        if (notesWithSuppressed.has(path)) exemptedNoteCount++;
        else passedNoteCount++;
      }
      const uncheckable: UncheckableEntry[] = [...uncheckableMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([notePath, info]) => ({
          notePath,
          standardIds: [...info.standardIds],
          reason: info.reason,
        }));
      return {
        requestId: meta.requestId,
        snapshotRevision: meta.snapshotRevision,
        settingsFingerprint: meta.settingsFingerprint,
        standardsRevision: meta.standardsRevision,
        generatedAt: meta.generatedAt ?? Date.now(),
        auditedStandardIds: meta.auditedStandardIds,
        matchedNoteCounts,
        matchedNoteCount: allMatchedPaths.size,
        passedNoteCount,
        exemptedNoteCount,
        issues,
        suppressedIssues,
        uncheckable,
        conflicts,
        declarationWarnings: meta.declarationWarnings,
        scopeWarnings: meta.scopeWarnings,
      };
    },
  };
}

export function evaluateAudit(input: {
  requestId: number;
  snapshotRevision: number;
  settingsFingerprint: string;
  standardsRevision: number;
  generatedAt?: number;
  standards: readonly MetadataStandard[];
  exceptions: readonly AuditException[];
  declarations: TypeDeclarations;
  matchedByStandard: ReadonlyMap<string, { effectivePaths: readonly string[]; unknownPaths: ReadonlyMap<string, UncheckableReason> }>;
  filesByPath: ReadonlyMap<string, FileMeta>;
  scopeWarnings?: readonly ScopeWarning[];
}): AuditReport {
  const declarationWarnings = collectDeclarationWarnings(input.standards, input.declarations);
  const declarationConflictMap = buildDeclarationConflictMap(declarationWarnings);
  const acc = createAuditAccumulator(input.exceptions, declarationConflictMap);

  for (const standard of input.standards) {
    const scopeRes = input.matchedByStandard.get(standard.id);
    if (!scopeRes) continue;
    for (const [path, reason] of scopeRes.unknownPaths.entries()) {
      acc.addUncheckable(path, standard.id, reason);
    }
    for (const path of scopeRes.effectivePaths) {
      const file = input.filesByPath.get(path);
      if (!file || file.metadataStatus === 'unavailable' || file.frontmatterParseError) {
        acc.addUncheckable(path, standard.id, file?.frontmatterParseError ? 'frontmatter-invalid' : 'metadata-stale');
        continue;
      }
      acc.addMatched(path, standard);
    }
  }

  for (const [path, noteStandards] of acc.getMatchedEntries()) {
    const file = input.filesByPath.get(path);
    if (file) acc.processNote(path, file, noteStandards);
  }

  return acc.finalize({
    requestId: input.requestId,
    snapshotRevision: input.snapshotRevision,
    settingsFingerprint: input.settingsFingerprint,
    standardsRevision: input.standardsRevision,
    generatedAt: input.generatedAt,
    auditedStandardIds: input.standards.map(s => s.id),
    declarationWarnings,
    scopeWarnings: [...(input.scopeWarnings ?? [])],
  });
}
