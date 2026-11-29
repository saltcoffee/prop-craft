import type { MetadataStandard, StandardFieldRule } from './standard';
import { scalarIdentity, valueIdentity, valueTargetToRaw } from './property-value';
import { isTypeCompatible } from './type-config';

export type StandardConflictReason =
  | 'key-casing-conflict'
  | 'expected-type-conflict'
  | 'allowed-values-disjoint'
  | 'default-value-conflict'
  | 'key-role-conflict'
  | 'legacy-target-conflict';

export interface StandardConflictEntry {
  id: string;
  notePath: string;
  fieldKey: string;
  standardIds: readonly string[];
  standardNames: readonly string[];
  reasons: readonly StandardConflictReason[];
  details: readonly string[];
}

interface RuleBinding {
  standard: MetadataStandard;
  rule: StandardFieldRule;
}

interface LegacyBinding {
  standard: MetadataStandard;
  rule: StandardFieldRule;
  legacyKey: string;
}

function intersectAllowedValues(bindings: readonly RuleBinding[]): boolean {
  const withAllowed = bindings.filter(b => b.rule.allowedValues && b.rule.allowedValues.length > 0);
  if (withAllowed.length < 2) return true;
  let current = new Set(withAllowed[0].rule.allowedValues!.map(scalarIdentity));
  for (let i = 1; i < withAllowed.length; i++) {
    const next = new Set(withAllowed[i].rule.allowedValues!.map(scalarIdentity));
    current = new Set([...current].filter(id => next.has(id)));
    if (current.size === 0) return false;
  }
  return true;
}

function defaultValuesConflict(bindings: readonly RuleBinding[]): boolean {
  const withDefault = bindings.filter(b => b.rule.defaultValue !== undefined);
  if (withDefault.length === 0) return false;

  const defaultIdentities = new Set(withDefault.map(b => valueIdentity(valueTargetToRaw(b.rule.defaultValue!))));
  if (defaultIdentities.size > 1) return true;

  for (const source of withDefault) {
    const raw = valueTargetToRaw(source.rule.defaultValue!);
    for (const other of bindings) {
      if (other.rule.expectedType !== 'any' && !isTypeCompatible(other.rule.expectedType, raw)) {
        return true;
      }
      if (other.rule.allowedValues && other.rule.allowedValues.length > 0) {
        const allowedSet = new Set(other.rule.allowedValues.map(scalarIdentity));
        if (source.rule.defaultValue!.type === 'list') {
          if (source.rule.defaultValue!.value.some(item => !allowedSet.has(scalarIdentity(item)))) return true;
        } else if (!allowedSet.has(scalarIdentity(source.rule.defaultValue!))) {
          return true;
        }
      }
    }
  }
  return false;
}

export function detectNoteConflicts(
  notePath: string,
  standards: readonly MetadataStandard[],
): {
  conflicts: StandardConflictEntry[];
  conflictedLowerKeys: Set<string>;
  conflictedLegacyLowerKeys: Set<string>;
} {
  const conflicts: StandardConflictEntry[] = [];
  const conflictedLowerKeys = new Set<string>();
  const conflictedLegacyLowerKeys = new Set<string>();
  if (standards.length < 2) return { conflicts, conflictedLowerKeys, conflictedLegacyLowerKeys };

  const byLowerKey = new Map<string, RuleBinding[]>();
  const legacyByLowerKey = new Map<string, LegacyBinding[]>();

  for (const standard of standards) {
    for (const rule of standard.fields) {
      const lowerKey = rule.key.toLowerCase();
      const list = byLowerKey.get(lowerKey) ?? [];
      list.push({ standard, rule });
      byLowerKey.set(lowerKey, list);

      for (const legacyKey of rule.legacyKeys ?? []) {
        const legacyLower = legacyKey.toLowerCase();
        const legacyList = legacyByLowerKey.get(legacyLower) ?? [];
        legacyList.push({ standard, rule, legacyKey });
        legacyByLowerKey.set(legacyLower, legacyList);
      }
    }
  }

  for (const [lowerKey, bindings] of byLowerKey.entries()) {
    const reasons: StandardConflictReason[] = [];
    const details: string[] = [];
    const involvedMap = new Map<string, MetadataStandard>();
    for (const b of bindings) involvedMap.set(b.standard.id, b.standard);

    const legacyMatches = legacyByLowerKey.get(lowerKey) ?? [];
    const roleConflicts = legacyMatches.filter(l => l.rule.key.toLowerCase() !== lowerKey);
    if (roleConflicts.length > 0) {
      reasons.push('key-role-conflict');
      for (const rc of roleConflicts) {
        involvedMap.set(rc.standard.id, rc.standard);
        details.push(`${rc.standard.name}: ${rc.legacyKey} → ${rc.rule.key}`);
      }
    }

    if (bindings.length >= 2) {
      const distinctKeys = new Set(bindings.map(b => b.rule.key));
      if (distinctKeys.size > 1) {
        reasons.push('key-casing-conflict');
        details.push([...distinctKeys].join(' / '));
      }
      const concreteTypes = new Set(bindings.map(b => b.rule.expectedType).filter(t => t !== 'any'));
      if (concreteTypes.size > 1) {
        reasons.push('expected-type-conflict');
        details.push([...concreteTypes].join(' vs '));
      }
      if (!intersectAllowedValues(bindings)) {
        reasons.push('allowed-values-disjoint');
        details.push('allowed-values-disjoint');
      }
      if (defaultValuesConflict(bindings)) {
        reasons.push('default-value-conflict');
        details.push('default-value-conflict');
      }
    }

    if (reasons.length > 0) {
      conflictedLowerKeys.add(lowerKey);
      const involved = [...involvedMap.values()];
      conflicts.push({
        id: `conf_${notePath}_${lowerKey}`,
        notePath,
        fieldKey: bindings[0].rule.key,
        standardIds: involved.map(s => s.id),
        standardNames: involved.map(s => s.name),
        reasons,
        details,
      });
    }
  }

  for (const [legacyLower, legacyBindings] of legacyByLowerKey.entries()) {
    if (byLowerKey.has(legacyLower)) {
      if (legacyBindings.some(l => l.rule.key.toLowerCase() !== legacyLower)) {
        conflictedLegacyLowerKeys.add(legacyLower);
      }
    }
    const targetLowerSet = new Set(legacyBindings.map(l => l.rule.key.toLowerCase()));
    if (targetLowerSet.size > 1) {
      conflictedLegacyLowerKeys.add(legacyLower);
      const involved = [...new Map(legacyBindings.map(l => [l.standard.id, l.standard])).values()];
      conflicts.push({
        id: `conf_legacy_${notePath}_${legacyLower}`,
        notePath,
        fieldKey: legacyBindings[0].legacyKey,
        standardIds: involved.map(s => s.id),
        standardNames: involved.map(s => s.name),
        reasons: ['legacy-target-conflict'],
        details: legacyBindings.map(l => `${l.standard.name}: ${l.legacyKey} → ${l.rule.key}`),
      });
    }
  }

  return { conflicts, conflictedLowerKeys, conflictedLegacyLowerKeys };
}
