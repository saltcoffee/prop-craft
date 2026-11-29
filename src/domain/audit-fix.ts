import type { AuditIssue } from './audit';
import { OperationError } from './errors';
import type { ChangeOperation, ValueConversion, ValueMappingRule } from './models';
import { validateOperation } from './operation';
import { EMPTY_STATES, scalarFromRaw, scalarIdentity, type EmptyState, type ValueScalar } from './property-value';
import type { ScopeQuery } from './scope';
import { standardToScopeQuery, type MetadataStandard, type StandardExpectedType } from './standard';
import { validateValueMapping } from './value-mapping';

export interface AuditRepairPlan {
  operation: ChangeOperation;
  scope: ScopeQuery;
  paths: string[];
}

export function auditConversionKinds(expectedType: StandardExpectedType): readonly ValueConversion['kind'][] {
  switch (expectedType) {
    case 'number': return ['text-to-number'];
    case 'list': return ['wrap-list', 'split-list'];
    case 'date':
    case 'datetime': return ['normalize-date'];
    default: return [];
  }
}

function uniqueSortedPaths(issues: readonly AuditIssue[]): string[] {
  return [...new Set(issues.map(issue => issue.notePath))].sort((a, b) => a.localeCompare(b));
}

function assertCommonIssueGroup(
  issues: readonly AuditIssue[],
  expectedKind: AuditIssue['kind'],
  standard: MetadataStandard,
): { fieldKey: string; paths: string[] } {
  if (issues.length === 0) throw new OperationError('audit-no-repair-target');
  const first = issues[0];
  if (first.kind !== expectedKind || first.standardId !== standard.id) {
    throw new OperationError('audit-no-repair-target');
  }
  for (const issue of issues) {
    if (issue.kind !== expectedKind || issue.standardId !== standard.id || issue.fieldKey !== first.fieldKey) {
      throw new OperationError('audit-no-repair-target');
    }
  }
  return { fieldKey: first.fieldKey, paths: uniqueSortedPaths(issues) };
}

export function buildFillRepair(
  issues: readonly AuditIssue[],
  standard: MetadataStandard,
): AuditRepairPlan {
  const { fieldKey, paths } = assertCommonIssueGroup(issues, 'missing-required', standard);
  const rule = standard.fields.find(item => item.key === fieldKey);
  if (!rule || rule.defaultValue === undefined) throw new OperationError('audit-no-repair-target');

  const statesSet = new Set<EmptyState>();
  const whitespaceSeen = new Set<string>();
  for (const issue of issues) {
    if (issue.fieldState === 'whitespace') {
      if (typeof issue.currentValue !== 'string' || rule.defaultValue.type === 'list') {
        throw new OperationError('audit-no-repair-target');
      }
      whitespaceSeen.add(issue.currentValue);
    } else if (EMPTY_STATES.includes(issue.fieldState as EmptyState)) {
      statesSet.add(issue.fieldState as EmptyState);
    } else {
      throw new OperationError('audit-no-repair-target');
    }
  }

  const defaultValue = rule.defaultValue;
  const rules: ValueMappingRule[] = defaultValue.type === 'list'
    ? []
    : [...whitespaceSeen].sort().map((raw, index) => ({
        id: `ws_${index}`,
        from: { type: 'text', value: raw },
        to: defaultValue,
      }));
  const fillStates = EMPTY_STATES.filter(state => statesSet.has(state));

  const operation: ChangeOperation = {
    kind: 'mapPropertyValues',
    key: fieldKey,
    mode: 'field',
    rules,
    ...(fillStates.length > 0 ? { fill: { states: fillStates, target: structuredClone(defaultValue) } } : {}),
  };
  validateOperation(operation);
  const mappingIssues = validateValueMapping(operation);
  if (mappingIssues.length > 0) throw new OperationError(mappingIssues[0].code);

  return {
    operation,
    scope: standardToScopeQuery(standard.scope),
    paths,
  };
}

export function buildLegacyKeyRepair(
  issues: readonly AuditIssue[],
  standard: MetadataStandard,
): AuditRepairPlan {
  const { fieldKey, paths } = assertCommonIssueGroup(issues, 'nonstandard-key', standard);
  const legacyKey = issues[0].legacyKey;
  if (!legacyKey || issues.some(issue => issue.legacyKey !== legacyKey)) {
    throw new OperationError('audit-no-repair-target');
  }
  const operation: ChangeOperation = {
    kind: 'mergeProperty',
    from: legacyKey,
    to: fieldKey,
  };
  validateOperation(operation);
  return {
    operation,
    scope: standardToScopeQuery(standard.scope),
    paths,
  };
}

export function buildAllowedValueRepair(
  issues: readonly AuditIssue[],
  standard: MetadataStandard,
  mappings: readonly { from: ValueScalar; to: ValueScalar }[],
): AuditRepairPlan {
  const { fieldKey, paths } = assertCommonIssueGroup(issues, 'value-not-allowed', standard);
  const fieldRule = standard.fields.find(item => item.key === fieldKey);
  if (!fieldRule || mappings.length === 0) throw new OperationError('audit-no-repair-target');

  const allowedSet = fieldRule.allowedValues && fieldRule.allowedValues.length > 0
    ? new Set(fieldRule.allowedValues.map(scalarIdentity))
    : null;

  const mappingTable = new Map<string, { from: ValueScalar; to: ValueScalar }>();
  for (const mapping of mappings) {
    if (allowedSet && !allowedSet.has(scalarIdentity(mapping.to))) {
      throw new OperationError('audit-no-repair-target');
    }
    const fromId = scalarIdentity(mapping.from);
    const prev = mappingTable.get(fromId);
    if (prev && scalarIdentity(prev.to) !== scalarIdentity(mapping.to)) {
      throw new OperationError('mapping-source-conflict');
    }
    mappingTable.set(fromId, { from: mapping.from, to: mapping.to });
  }

  let hasList = false;
  let hasScalar = false;
  for (const issue of issues) {
    if (issue.actualType === 'list') hasList = true;
    else hasScalar = true;
    for (const raw of issue.disallowedValues ?? []) {
      const scalar = scalarFromRaw(raw);
      if (!scalar || !mappingTable.has(scalarIdentity(scalar))) {
        throw new OperationError('audit-no-repair-target');
      }
    }
  }
  if (fieldRule.expectedType === 'any' && hasList && hasScalar) {
    throw new OperationError('audit-no-repair-target');
  }

  const mode: 'field' | 'member' = fieldRule.expectedType === 'list' || hasList ? 'member' : 'field';
  const rules: ValueMappingRule[] = [...mappingTable.values()].map((entry, index) => ({
    id: `r_${index}`,
    from: entry.from,
    to: entry.to,
  }));

  const operation: ChangeOperation = mode === 'member'
    ? { kind: 'mapPropertyValues', key: fieldKey, mode: 'member', rules }
    : { kind: 'mapPropertyValues', key: fieldKey, mode: 'field', rules };
  validateOperation(operation);
  const mappingIssues = validateValueMapping(operation);
  if (mappingIssues.length > 0) throw new OperationError(mappingIssues[0].code);

  return {
    operation,
    scope: standardToScopeQuery(standard.scope),
    paths,
  };
}

export function buildTypeConversionRepair(
  issues: readonly AuditIssue[],
  standard: MetadataStandard,
  conversion: ValueConversion,
): AuditRepairPlan {
  const { fieldKey, paths } = assertCommonIssueGroup(issues, 'type-mismatch', standard);
  const rule = standard.fields.find(item => item.key === fieldKey);
  if (!rule || !auditConversionKinds(rule.expectedType).includes(conversion.kind)
    || (conversion.kind === 'normalize-date' && conversion.target !== rule.expectedType)) {
    throw new OperationError('audit-no-repair-target');
  }
  const sourceMap = new Map<string, ValueScalar>();
  for (const issue of issues) {
    const scalar = scalarFromRaw(issue.currentValue);
    if (!scalar) continue;
    if (conversion.kind !== 'wrap-list' && scalar.type !== 'text') continue;
    sourceMap.set(scalarIdentity(scalar), scalar);
  }
  const sources = [...sourceMap.values()];
  if (sources.length === 0) throw new OperationError('audit-no-repair-target');

  const operation: ChangeOperation = {
    kind: 'convertPropertyType',
    key: fieldKey,
    sources,
    conversion,
  };
  validateOperation(operation);
  return {
    operation,
    scope: standardToScopeQuery(standard.scope),
    paths,
  };
}
