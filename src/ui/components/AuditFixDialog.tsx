import { useMemo, useState } from 'preact/hooks';
import type { AuditIssue } from '../../domain/audit';
import { auditConversionKinds, buildAllowedValueRepair, buildTypeConversionRepair, type AuditRepairPlan } from '../../domain/audit-fix';
import { issueCode } from '../../domain/errors';
import type { ValueConversion, ValueScalar } from '../../domain/models';
import { scalarFromRaw, scalarIdentity, scalarToRaw } from '../../domain/property-value';
import type { MetadataStandard } from '../../domain/standard';
import { analyzeConversion } from '../../domain/value-conversion';
import type { Translate } from '../../i18n';
import { issueText } from '../text';
import { displayScalar } from '../value-format';
import { Dialog } from './Dialog';

const CONVERSION_LABEL: Record<ValueConversion['kind'], 'conversion.kind.text-to-number' | 'conversion.kind.wrap-list' | 'conversion.kind.split-list' | 'conversion.kind.normalize-date'> = {
  'text-to-number': 'conversion.kind.text-to-number',
  'wrap-list': 'conversion.kind.wrap-list',
  'split-list': 'conversion.kind.split-list',
  'normalize-date': 'conversion.kind.normalize-date',
};

const CONVERSION_STATUS: Record<string, 'conversion.status.ready' | 'conversion.status.confirm' | 'conversion.status.fail' | 'conversion.status.noop'> = {
  ready: 'conversion.status.ready',
  'needs-confirmation': 'conversion.status.confirm',
  unconvertible: 'conversion.status.fail',
  noop: 'conversion.status.noop',
};

export function AuditFixDialog({
  kind,
  issues,
  standard,
  t,
  onCancel,
  onSubmit,
}: {
  kind: 'value-not-allowed' | 'type-mismatch';
  issues: readonly AuditIssue[];
  standard: MetadataStandard;
  t: Translate;
  onCancel: () => void;
  onSubmit: (plan: AuditRepairPlan) => void;
}) {
  const fieldKey = issues[0]?.fieldKey ?? '';
  const rule = standard.fields.find(item => item.key === fieldKey);
  const [error, setError] = useState<string>();

  const disallowedSources = useMemo(() => {
    const map = new Map<string, { scalar: ValueScalar; noteCount: number }>();
    for (const issue of issues) {
      for (const raw of issue.disallowedValues ?? []) {
        const scalar = scalarFromRaw(raw);
        if (!scalar) continue;
        const id = scalarIdentity(scalar);
        const existing = map.get(id);
        if (existing) existing.noteCount++;
        else map.set(id, { scalar, noteCount: 1 });
      }
    }
    return [...map.entries()];
  }, [issues]);

  const [targets, setTargets] = useState<Record<string, string>>({});

  const typeSources = useMemo(() => {
    const map = new Map<string, { scalar: ValueScalar; noteCount: number }>();
    for (const issue of issues) {
      const scalar = scalarFromRaw(issue.currentValue);
      if (!scalar) continue;
      const id = scalarIdentity(scalar);
      const existing = map.get(id);
      if (existing) existing.noteCount++;
      else map.set(id, { scalar, noteCount: 1 });
    }
    return [...map.values()];
  }, [issues]);

  const conversionKinds = auditConversionKinds(rule?.expectedType ?? 'any');
  const [convKind, setConvKind] = useState<ValueConversion['kind']>(() => conversionKinds[0] ?? 'text-to-number');
  const [delimiterKind, setDelimiterKind] = useState<'literal' | 'newline'>('literal');
  const [delimiterText, setDelimiterText] = useState(',');
  const [trimItems, setTrimItems] = useState(true);
  const [dropEmptyItems, setDropEmptyItems] = useState(true);
  const dateTarget = rule?.expectedType === 'datetime' ? 'datetime' : 'date';
  const [region, setRegion] = useState<'MDY' | 'DMY' | 'YMD'>('MDY');

  const conversion: ValueConversion = convKind === 'split-list'
    ? { kind: 'split-list', delimiter: delimiterKind === 'newline' ? { kind: 'newline' } : { kind: 'literal', value: delimiterText }, trimItems, dropEmptyItems }
    : convKind === 'normalize-date'
      ? { kind: 'normalize-date', target: dateTarget, regionFormat: region }
      : { kind: convKind };

  const submitAllowed = () => {
    setError(undefined);
    try {
      const allowedValues = rule?.allowedValues ?? [];
      const mappings: Array<{ from: ValueScalar; to: ValueScalar }> = [];
      for (const [id, entry] of disallowedSources) {
        const chosenId = targets[id];
        const target = allowedValues.find(item => scalarIdentity(item) === chosenId);
        if (!target) {
          setError(issueText(t, 'audit-no-repair-target'));
          return;
        }
        mappings.push({ from: entry.scalar, to: target });
      }
      onSubmit(buildAllowedValueRepair(issues, standard, mappings));
    } catch (err) {
      setError(issueText(t, issueCode(err, 'audit-no-repair-target')));
    }
  };

  const submitType = () => {
    setError(undefined);
    try {
      if (convKind === 'split-list' && delimiterKind === 'literal' && !delimiterText) {
        setError(t('conversion.literalEmpty'));
        return;
      }
      onSubmit(buildTypeConversionRepair(issues, standard, conversion));
    } catch (err) {
      setError(issueText(t, issueCode(err, 'audit-no-repair-target')));
    }
  };

  if (kind === 'value-not-allowed') {
    const allowedOptions = rule?.allowedValues ?? [];
    return <Dialog drawer title={t('audit.fix.allowedTitle', { key: fieldKey })} closeLabel={t('common.close')} onClose={onCancel}>
      <div class="propcraft-drawer-body">
        <div class="propcraft-group">{t('audit.fix.allowedHint')}</div>
        <div class="propcraft-table-wrap">
          <table class="propcraft-table">
            <thead>
              <tr>
                <th scope="col">{t('mapping.source')}</th>
                <th scope="col" class="num">{t('conversion.trialColumn.notes')}</th>
                <th scope="col">{t('mapping.targetValue')}</th>
              </tr>
            </thead>
            <tbody>
              {disallowedSources.map(([id, entry]) => <tr key={id}>
                <td>{displayScalar(entry.scalar)} ({entry.scalar.type})</td>
                <td class="num">{entry.noteCount}</td>
                <td>
                  <select class="propcraft-input" value={targets[id] ?? ''} onChange={e => setTargets(cur => ({ ...cur, [id]: e.currentTarget.value }))}>
                    <option value="">{t('audit.fix.chooseTarget')}</option>
                    {allowedOptions.map((opt, idx) => {
                      const optId = scalarIdentity(opt);
                      return <option key={idx} value={optId}>{displayScalar(opt)} ({opt.type})</option>;
                    })}
                  </select>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>
        {error ? <div class="propcraft-warn" role="alert">{error}</div> : null}
      </div>
      <div class="propcraft-drawer-actions">
        <button type="button" class="propcraft-btn" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" class="propcraft-btn mod-cta" onClick={submitAllowed}>{t('audit.fix.openPreview')}</button>
      </div>
    </Dialog>;
  }

  const eligibleSources = typeSources.filter(item => convKind === 'wrap-list' || item.scalar.type === 'text');
  return <Dialog drawer title={t('audit.fix.typeTitle', { key: fieldKey })} closeLabel={t('common.close')} onClose={onCancel}>
    <div class="propcraft-drawer-body">
      <div class="propcraft-group">{t('audit.fix.typeHint')}</div>
      <div class="propcraft-field">
        <span>{t('conversion.kind')}</span>
        <select class="propcraft-input" value={convKind} onChange={e => setConvKind(e.currentTarget.value as ValueConversion['kind'])}>
          {conversionKinds.map(item => <option key={item} value={item}>{t(CONVERSION_LABEL[item])}</option>)}
        </select>
      </div>

      {convKind === 'split-list' ? <div class="propcraft-group">
        <div class="propcraft-field">
          <span>{t('conversion.delimiter')}</span>
          <select class="propcraft-input" value={delimiterKind} onChange={e => setDelimiterKind(e.currentTarget.value as 'literal' | 'newline')}>
            <option value="literal">{t('conversion.delimiter.literal')}</option>
            <option value="newline">{t('conversion.delimiter.newline')}</option>
          </select>
        </div>
        {delimiterKind === 'literal' ? <input class="propcraft-input" placeholder={t('conversion.delimiterValue')} aria-label={t('conversion.delimiterValue')} value={delimiterText} onInput={e => setDelimiterText(e.currentTarget.value)} /> : null}
        <label class="propcraft-check"><input type="checkbox" checked={trimItems} onChange={e => setTrimItems(e.currentTarget.checked)} />{t('conversion.trimItems')}</label>
        <label class="propcraft-check"><input type="checkbox" checked={dropEmptyItems} onChange={e => setDropEmptyItems(e.currentTarget.checked)} />{t('conversion.dropEmptyItems')}</label>
      </div> : null}

      {convKind === 'normalize-date' ? <div class="propcraft-group">
        <div class="propcraft-field">
          <span>{t('conversion.dateTarget')}</span>
          <code>{dateTarget === 'date' ? 'YYYY-MM-DD' : 'YYYY-MM-DDTHH:mm'}</code>
        </div>
        <div class="propcraft-field">
          <span>{t('conversion.region')}</span>
          <select class="propcraft-input" value={region} onChange={e => setRegion(e.currentTarget.value as 'MDY' | 'DMY' | 'YMD')}>
            <option value="MDY">MM/DD/YYYY</option><option value="DMY">DD/MM/YYYY</option><option value="YMD">YYYY/MM/DD</option>
          </select>
        </div>
      </div> : null}

      <div class="propcraft-table-wrap">
        <table class="propcraft-table">
          <thead>
            <tr>
              <th scope="col">{t('conversion.trialColumn.source')}</th>
              <th scope="col">{t('conversion.trialColumn.result')}</th>
              <th scope="col" class="num">{t('conversion.trialColumn.notes')}</th>
              <th scope="col">{t('conversion.trialColumn.status')}</th>
            </tr>
          </thead>
          <tbody>
            {eligibleSources.map((entry, idx) => {
              const analysis = analyzeConversion(scalarToRaw(entry.scalar), conversion);
              return <tr key={idx}>
                <td>{displayScalar(entry.scalar)}</td>
                <td>{analysis.candidate === undefined ? '—' : JSON.stringify(analysis.candidate)}</td>
                <td class="num">{entry.noteCount}</td>
                <td>{t(CONVERSION_STATUS[analysis.outcome])}{analysis.issues[0] ? <div class="propcraft-muted">{issueText(t, analysis.issues[0].code)}</div> : null}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      {error ? <div class="propcraft-warn" role="alert">{error}</div> : null}
    </div>
    <div class="propcraft-drawer-actions">
      <button type="button" class="propcraft-btn" onClick={onCancel}>{t('common.cancel')}</button>
      <button type="button" class="propcraft-btn mod-cta" disabled={conversionKinds.length === 0 || eligibleSources.length === 0} onClick={submitType}>{t('audit.fix.openPreview')}</button>
    </div>
  </Dialog>;
}
