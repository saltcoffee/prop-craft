import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AuditIssue, AuditReport } from '../../domain/audit';
import type { AuditIssueKind, MetadataStandard } from '../../domain/standard';
import type { Translate } from '../../i18n';
import type PropCraftPlugin from '../../main';
import { displayScalar, displayValue } from '../value-format';

const GROUP_ORDER: readonly AuditIssueKind[] = [
  'missing-required',
  'nonstandard-key',
  'value-not-allowed',
  'type-mismatch',
];

function issueGroupKey(issue: AuditIssue): string {
  return JSON.stringify([issue.standardId, issue.fieldKey, issue.legacyKey]);
}

export function AuditResultsView({
  plugin,
  report,
  stale,
  recheckMessage,
  running,
  progress,
  busyWrite,
  standardsById,
  t,
  onRerun,
  onCancelRun,
  onEditStandard,
  onIgnoreIssue,
  onStartRepair,
}: {
  plugin: PropCraftPlugin;
  report: AuditReport | null;
  stale: boolean;
  recheckMessage?: string;
  running: boolean;
  progress: { done: number; total: number } | null;
  busyWrite: boolean;
  standardsById: ReadonlyMap<string, MetadataStandard>;
  t: Translate;
  onRerun: () => void;
  onCancelRun: () => void;
  onEditStandard: (standardId: string) => void;
  onIgnoreIssue: (issue: AuditIssue) => void;
  onStartRepair: (kind: AuditIssueKind, issues: readonly AuditIssue[], standard: MetadataStandard) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSelectedIds(new Set());
  }, [report]);

  const issuesByKind = useMemo(() => {
    const grouped = new Map<AuditIssueKind, Map<string, AuditIssue[]>>();
    for (const kind of GROUP_ORDER) grouped.set(kind, new Map());
    if (!report) return grouped;
    for (const issue of report.issues) {
      const kindMap = grouped.get(issue.kind)!;
      const gKey = issueGroupKey(issue);
      const list = kindMap.get(gKey) ?? [];
      list.push(issue);
      kindMap.set(gKey, list);
    }
    return grouped;
  }, [report]);

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds(cur => {
      const next = new Set(cur);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const setGroupSelection = (items: readonly AuditIssue[], checked: boolean) => {
    setSelectedIds(cur => {
      const next = new Set(cur);
      for (const item of items) {
        if (!item.repairable) continue;
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  };

  if (running) {
    const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
    return <section class="propcraft-group" role="status" aria-live="polite">
      <div class="propcraft-progress-title">{t('audit.running', { done: progress?.done ?? 0, total: progress?.total ?? 0 })}</div>
      <div class="propcraft-progress-track"><div class="propcraft-progress-bar" style={{ width: `${pct}%` }} /></div>
      <div class="propcraft-toolbar"><button type="button" class="propcraft-btn" onClick={onCancelRun}>{t('common.cancel')}</button></div>
    </section>;
  }

  if (!report) return null;

  const isClean = !stale && report.matchedNoteCount > 0
    && report.issues.length === 0
    && report.uncheckable.length === 0
    && report.conflicts.length === 0
    && report.scopeWarnings.length === 0;

  const renderIssueReason = (issue: AuditIssue): string => {
    if (issue.kind === 'nonstandard-key') {
      return t('audit.reason.nonstandardKey', { legacy: issue.legacyKey ?? '', key: issue.fieldKey });
    }
    return t(issue.reasonCode as Parameters<Translate>[0]);
  };

  const repairButtonLabel = (kind: AuditIssueKind, fieldKey: string, count: number): string => {
    if (kind === 'missing-required') return t('audit.group.fixFill', { count });
    if (kind === 'nonstandard-key') return t('audit.group.fixLegacy', { key: fieldKey, count });
    if (kind === 'value-not-allowed') return t('audit.group.fixAllowed', { count });
    return t('audit.group.fixType', { count });
  };

  return <section class="propcraft-audit-results">
    <div class="propcraft-section-title">{t('audit.title')}</div>

    {recheckMessage ? <div class="propcraft-group" role="status">{recheckMessage}</div> : null}

    {stale ? <div class="propcraft-group propcraft-warn" role="status">
      <div>{t('audit.staleBanner')}</div>
      <div class="propcraft-toolbar"><button type="button" class="propcraft-btn" onClick={onRerun}>{t('audit.rerun')}</button></div>
    </div> : null}

    {report.scopeWarnings.map(sw => <div class="propcraft-group propcraft-warn" key={sw.standardId} role="status">
      <span>{t('audit.scopeWarn', { name: sw.standardName, folder: sw.folderPath })}</span>{' '}
      <button type="button" class="propcraft-link" onClick={() => onEditStandard(sw.standardId)}>{t('standards.action.edit')}</button>
    </div>)}

    {report.declarationWarnings.length > 0 ? <div class="propcraft-group" role="status">
      {t('audit.declarationWarnBanner', { count: report.declarationWarnings.length })}
    </div> : null}

    <div class="propcraft-stats">
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.matchedNoteCount}</div><div class="propcraft-stat-label">{t('audit.summary.matched')}</div></div>
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.passedNoteCount}</div><div class="propcraft-stat-label">{t('audit.summary.passed')}</div></div>
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.exemptedNoteCount}</div><div class="propcraft-stat-label">{t('audit.summary.exempted')}</div></div>
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.issues.length}</div><div class="propcraft-stat-label">{t('audit.summary.issues')}</div></div>
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.uncheckable.length}</div><div class="propcraft-stat-label">{t('audit.summary.uncheckable')}</div></div>
      <div class="propcraft-stat"><div class="propcraft-stat-value">{report.conflicts.length}</div><div class="propcraft-stat-label">{t('audit.summary.conflicts')}</div></div>
    </div>

    <div class="propcraft-muted">
      {t('audit.summary.meta', {
        rev: report.snapshotRevision,
        time: new Date(report.generatedAt).toLocaleTimeString(),
        exceptions: report.suppressedIssues.length,
      })}
    </div>

    {report.matchedNoteCount === 0 ? <div class="propcraft-empty">{t('audit.zeroMatch')}</div> : null}
    {isClean ? <div class="propcraft-group" role="status">
      {t('audit.clean', { count: report.passedNoteCount + report.exemptedNoteCount })}
      {report.exemptedNoteCount > 0 ? t('audit.cleanExempted', { exempted: report.exemptedNoteCount }) : ''}
    </div> : null}

    {report.conflicts.length > 0 ? <div class="propcraft-group">
      <div class="propcraft-section-title">{t('audit.section.conflicts', { count: report.conflicts.length })}</div>
      <div class="propcraft-muted">{t('audit.conflicts.hint')}</div>
      {report.conflicts.map(conflict => <div class="propcraft-suggestion" key={conflict.id}>
        <div>
          <strong class="propcraft-path">{conflict.notePath}</strong> · <code>{conflict.fieldKey}</code>
          <div class="propcraft-muted">
            {conflict.standardNames.join(' vs ')} — {conflict.reasons.map(r => t(`audit.conflict.${r}`)).join('; ')}
          </div>
        </div>
        <div class="propcraft-actions">
          <button type="button" class="propcraft-link" onClick={() => void plugin.openNote(conflict.notePath)}>{t('audit.action.openNote')}</button>
          <button type="button" class="propcraft-link" onClick={() => onEditStandard(conflict.standardIds[0])}>{t('standards.action.edit')}</button>
        </div>
      </div>)}
    </div> : null}

    {GROUP_ORDER.map(kind => {
      const subGroups = issuesByKind.get(kind)!;
      const totalInKind = [...subGroups.values()].reduce((acc, items) => acc + items.length, 0);
      if (totalInKind === 0) return null;
      return <div class="propcraft-group" key={kind}>
        <div class="propcraft-section-title">{t(`audit.section.${kind}`, { count: totalInKind })}</div>
        {[...subGroups.entries()].map(([gKey, items]) => {
          const sample = items[0];
          const standard = standardsById.get(sample.standardId);
          const repairableItems = items.filter(item => item.repairable);
          const selectedInGroup = repairableItems.filter(item => selectedIds.has(item.id));
          return <div class="propcraft-audit-subgroup" key={gKey}>
            <div class="propcraft-group-head">
              <div>
                <strong>{sample.standardName}</strong> · <code>{sample.legacyKey ? `${sample.legacyKey} → ${sample.fieldKey}` : sample.fieldKey}</code> ({items.length})
                {sample.allowedValues ? <div class="propcraft-muted">
                  {t('audit.allowedValues', { values: sample.allowedValues.map(displayScalar).join(', ') })}
                </div> : null}
              </div>
              <div class="propcraft-toolbar">
                {repairableItems.length > 0 ? <>
                  <button type="button" class="propcraft-link" onClick={() => setGroupSelection(items, true)}>{t('audit.group.selectAll', { count: repairableItems.length })}</button>
                  {selectedInGroup.length > 0 ? <button type="button" class="propcraft-link" onClick={() => setGroupSelection(items, false)}>{t('audit.group.clear')}</button> : null}
                  {standard ? <button
                    type="button"
                    class="propcraft-btn mod-cta"
                    disabled={stale || busyWrite || selectedInGroup.length === 0}
                    onClick={() => onStartRepair(kind, selectedInGroup, standard)}
                  >
                    {repairButtonLabel(kind, sample.fieldKey, selectedInGroup.length)}
                  </button> : null}
                </> : <span class="propcraft-badge">
                  {t(kind === 'missing-required' && sample.defaultValue === undefined ? 'audit.group.noDefault' : 'audit.group.manualOnly')}
                </span>}
              </div>
            </div>

            {items.map(issue => <div class="propcraft-suggestion" key={issue.id}>
              <div class="propcraft-audit-item-main">
                <label class="propcraft-check">
                  <input
                    type="checkbox"
                    disabled={!issue.repairable || stale || busyWrite}
                    checked={selectedIds.has(issue.id)}
                    onChange={e => toggleOne(issue.id, e.currentTarget.checked)}
                    aria-label={`${issue.notePath} ${issue.fieldKey}`}
                  />
                  <span class="propcraft-path">{issue.notePath}</span>
                </label>
                <div class="propcraft-muted">
                  {renderIssueReason(issue)}
                  {issue.currentValue !== undefined ? ` · ${t('audit.actual', { actual: displayValue(issue.currentValue) })}` : ''}
                  {issue.expectedType !== 'any' ? ` · ${t('audit.expected', { expected: issue.expectedType })}` : ''}
                  {issue.targetAlreadyExists ? ` · ${t('audit.targetExists')}` : ''}
                </div>
                {issue.disallowedValues ? <div class="propcraft-muted">
                  {t('audit.disallowedValues', { values: issue.disallowedValues.map(displayValue).join(', ') })}
                </div> : null}
              </div>
              <div class="propcraft-actions">
                <button type="button" class="propcraft-link" onClick={() => void plugin.openNote(issue.notePath)}>{t('audit.action.openNote')}</button>
                <button type="button" class="propcraft-link" onClick={() => onIgnoreIssue(issue)}>{t('audit.action.ignore')}</button>
              </div>
            </div>)}
          </div>;
        })}
      </div>;
    })}

    {report.uncheckable.length > 0 ? <div class="propcraft-group">
      <div class="propcraft-section-title">{t('audit.section.uncheckable', { count: report.uncheckable.length })}</div>
      <div class="propcraft-muted">{t('audit.uncheckable.hint')}</div>
      {report.uncheckable.map(entry => <div class="propcraft-suggestion" key={entry.notePath}>
        <div>
          <strong class="propcraft-path">{entry.notePath}</strong>
          <div class="propcraft-muted">{t(`audit.uncheckable.${entry.reason}`)}</div>
        </div>
        <div class="propcraft-actions">
          <button type="button" class="propcraft-link" onClick={() => void plugin.openNote(entry.notePath)}>{t('audit.action.openNote')}</button>
          <button type="button" class="propcraft-link" onClick={() => plugin.reindex()}>{t('overview.reindex')}</button>
        </div>
      </div>)}
    </div> : null}
  </section>;
}
