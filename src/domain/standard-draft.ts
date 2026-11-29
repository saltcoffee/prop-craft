import { RESERVED_KEYS } from '../constants';
import type { FileMeta } from './models';
import {
  actualValueType,
  classifyField,
  scalarFromRaw,
  scalarIdentity,
  type ActualValueType,
  type ValueScalar,
} from './property-value';
import { normalizeDeclaredType, type StandardExpectedType, type StandardScope } from './standard';
import { isTypeCompatible, type TypeDeclarations } from './type-config';

export interface StandardDraftValueSample {
  scalar: ValueScalar;
  noteCount: number;
}

export interface StandardDraftField {
  key: string;
  presentCount: number;
  nonEmptyCount: number;
  coverage: number;
  actualTypeCounts: Record<ActualValueType, number>;
  /** Reference label only (>= 80% single observed type); never auto-locked without user confirmation. */
  suggestedType: StandardExpectedType | 'mixed';
  declaredType?: string;
  declarationConflict: boolean;
  samples: readonly StandardDraftValueSample[];
  selected: boolean;
}

export interface StandardDraft {
  requestId: number;
  snapshotRevision: number;
  settingsFingerprint: string;
  scope: StandardScope;
  totalMatchedCount: number;
  checkableCount: number;
  uncheckableCount: number;
  fields: readonly StandardDraftField[];
}

interface FieldAccumulator {
  key: string;
  presentCount: number;
  nonEmptyCount: number;
  actualTypeCounts: Record<ActualValueType, number>;
  nonEmptyTypeCounts: Record<ActualValueType, number>;
  dateCount: number;
  datetimeCount: number;
  samples: Map<string, { scalar: ValueScalar; notePaths: Set<string> }>;
}

function emptyTypeCounts(): Record<ActualValueType, number> {
  return { text: 0, number: 0, boolean: 0, list: 0, null: 0, object: 0 };
}

function inferSuggestedType(acc: FieldAccumulator): StandardExpectedType | 'mixed' {
  if (acc.nonEmptyCount === 0) return 'any';
  const threshold = acc.nonEmptyCount * 0.8;
  if (acc.dateCount >= threshold) return 'date';
  if (acc.datetimeCount >= threshold) return 'datetime';
  const candidates: Array<{ type: ActualValueType; expected: StandardExpectedType }> = [
    { type: 'text', expected: 'text' },
    { type: 'number', expected: 'number' },
    { type: 'boolean', expected: 'checkbox' },
    { type: 'list', expected: 'list' },
  ];
  for (const item of candidates) {
    if (acc.nonEmptyTypeCounts[item.type] >= threshold) return item.expected;
  }
  return 'mixed';
}

function addSample(acc: FieldAccumulator, scalar: ValueScalar, notePath: string): void {
  const id = scalarIdentity(scalar);
  const existing = acc.samples.get(id);
  if (existing) {
    existing.notePaths.add(notePath);
  } else {
    acc.samples.set(id, { scalar, notePaths: new Set([notePath]) });
  }
}

export function buildStandardDraft(input: {
  requestId: number;
  snapshotRevision: number;
  settingsFingerprint: string;
  scope: StandardScope;
  files: readonly FileMeta[];
  uncheckableCount: number;
  declarations: TypeDeclarations;
}): StandardDraft {
  const checkableFiles = input.files.filter(
    file => !file.frontmatterParseError && file.metadataStatus !== 'unavailable',
  );
  const uncheckableCount = input.uncheckableCount + (input.files.length - checkableFiles.length);
  const checkableCount = checkableFiles.length;
  const fieldsMap = new Map<string, FieldAccumulator>();

  for (const file of checkableFiles) {
    const fm = file.rawFrontmatter;
    for (const key of Object.keys(fm)) {
      if (RESERVED_KEYS.has(key.toLowerCase())) continue;
      let acc = fieldsMap.get(key);
      if (!acc) {
        acc = {
          key,
          presentCount: 0,
          nonEmptyCount: 0,
          actualTypeCounts: emptyTypeCounts(),
          nonEmptyTypeCounts: emptyTypeCounts(),
          dateCount: 0,
          datetimeCount: 0,
          samples: new Map(),
        };
        fieldsMap.set(key, acc);
      }
      acc.presentCount++;
      const raw = fm[key];
      const actual = actualValueType(raw);
      acc.actualTypeCounts[actual]++;
      const state = classifyField(fm, key);
      if (state !== 'nonempty') continue;

      acc.nonEmptyCount++;
      acc.nonEmptyTypeCounts[actual]++;
      if (typeof raw === 'string') {
        if (isTypeCompatible('date', raw)) acc.dateCount++;
        else if (isTypeCompatible('datetime', raw)) acc.datetimeCount++;
      }
      if (Array.isArray(raw)) {
        for (const item of raw) {
          const scalar = scalarFromRaw(item);
          if (scalar) addSample(acc, scalar, file.path);
        }
      } else {
        const scalar = scalarFromRaw(raw);
        if (scalar) addSample(acc, scalar, file.path);
      }
    }
  }

  const fields: StandardDraftField[] = [...fieldsMap.values()]
    .sort((a, b) => b.presentCount - a.presentCount || a.key.localeCompare(b.key))
    .map(acc => {
      const suggestedType = inferSuggestedType(acc);
      const declaredType = input.declarations.kind === 'ready'
        ? input.declarations.declarations.get(acc.key.toLowerCase())
        : undefined;
      const normalizedDeclared = declaredType ? normalizeDeclaredType(declaredType) : null;
      const declarationConflict = Boolean(
        declaredType
        && suggestedType !== 'mixed'
        && suggestedType !== 'any'
        && normalizedDeclared !== suggestedType,
      );
      const samples: StandardDraftValueSample[] = [...acc.samples.values()]
        .map(item => ({ scalar: item.scalar, noteCount: item.notePaths.size }))
        .sort((a, b) => b.noteCount - a.noteCount || scalarIdentity(a.scalar).localeCompare(scalarIdentity(b.scalar)))
        .slice(0, 30);

      return {
        key: acc.key,
        presentCount: acc.presentCount,
        nonEmptyCount: acc.nonEmptyCount,
        coverage: checkableCount > 0 ? acc.presentCount / checkableCount : 0,
        actualTypeCounts: acc.actualTypeCounts,
        suggestedType,
        ...(declaredType ? { declaredType } : {}),
        declarationConflict,
        samples,
        selected: false,
      };
    });

  return {
    requestId: input.requestId,
    snapshotRevision: input.snapshotRevision,
    settingsFingerprint: input.settingsFingerprint,
    scope: structuredClone(input.scope),
    totalMatchedCount: checkableCount + uncheckableCount,
    checkableCount,
    uncheckableCount,
    fields,
  };
}
