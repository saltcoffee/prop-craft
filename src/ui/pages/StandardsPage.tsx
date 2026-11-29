import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { exclusionFingerprint } from '../../application/exclude';
import type { AuditIssue, AuditReport } from '../../domain/audit';
import { buildFillRepair, buildLegacyKeyRepair, type AuditRepairPlan } from '../../domain/audit-fix';
import { issueCode } from '../../domain/errors';
import type { AuditIssueKind, MetadataStandard } from '../../domain/standard';
import type { Translate } from '../../i18n';
import { AddExceptionModal, AuditExceptionsDrawer } from '../components/AuditExceptionsDrawer';
import { AuditFixDialog } from '../components/AuditFixDialog';
import { AuditResultsView } from '../components/AuditResultsView';
import { StandardDraftWizard } from '../components/StandardDraftWizard';
import { StandardEditor, type StandardEditorInitial } from '../components/StandardEditor';
import { issueText } from '../text';
import type { AuditTarget, PageProps } from '../types';

function formatScopeLabel(standard: MetadataStandard, t: Translate): string {
  if (standard.scope.base.kind === 'all') return t('standards.scopeAll');
  return standard.scope.base.includeSubfolders
    ? t('standards.scopeSubfolders', { path: standard.scope.base.path })
    : t('standards.scopeFolder', { path: standard.scope.base.path });
}

function auditBadges(report: AuditReport | null, standardId: string, stale: boolean, t: Translate) {
  if (!report?.auditedStandardIds.includes(standardId)) return [{ label: t('standards.badge.unaudited'), warning: false }];
  if (stale) return [{ label: t('standards.badge.stale'), warning: true }];
  if (report.scopeWarnings.some(item => item.standardId === standardId)) {
    return [{ label: t('standards.badge.scopeWarning'), warning: true }];
  }
  const badges: { label: string; warning: boolean }[] = [];
  const count = report.issues.filter(issue => issue.standardId === standardId).length;
  if (count > 0) badges.push({ label: t('standards.badge.issues', { count }), warning: true });
  if (report.conflicts.some(item => item.standardIds.includes(standardId))) badges.push({ label: t('standards.badge.conflicts'), warning: true });
  if (report.uncheckable.some(item => item.standardIds.includes(standardId))) badges.push({ label: t('standards.badge.uncheckable'), warning: true });
  if (report.suppressedIssues.some(item => item.issue.standardId === standardId)) badges.push({ label: t('standards.badge.exempted'), warning: false });
  if (badges.length === 0) {
    badges.push({ label: t(report.matchedNoteCounts.get(standardId) ? 'standards.badge.clean' : 'standards.badge.noMatches'), warning: false });
  }
  return badges;
}

export function StandardsPage({
  active,
  plugin,
  snapshot,
  requestScopedPreview,
  t,
  auditRecheck,
  indexStatus = 'ready',
}: PageProps & { active: boolean }) {
  const [stdState, setStdState] = useState(() => plugin.standardsService.getState());
  const [editorInitial, setEditorInitial] = useState<StandardEditorInitial | null>(null);
  const [showDraft, setShowDraft] = useState(false);
  const [showExceptions, setShowExceptions] = useState(false);
  const [ignoreTarget, setIgnoreTarget] = useState<AuditIssue | null>(null);
  const [fixTarget, setFixTarget] = useState<{
    kind: 'value-not-allowed' | 'type-mismatch';
    issues: readonly AuditIssue[];
    standard: MetadataStandard;
  } | null>(null);

  const [report, setReport] = useState<AuditReport | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditProgress, setAuditProgress] = useState<{ done: number; total: number } | null>(null);
  const [recheckMessage, setRecheckMessage] = useState<string>();
  const [error, setError] = useState<string>();

  const lastTargetRef = useRef<AuditTarget | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const lastRecheckRef = useRef<AuditTarget>();

  useEffect(() => {
    setStdState(plugin.standardsService.getState());
    return plugin.standardsService.subscribe(() => setStdState(plugin.standardsService.getState()));
  }, [plugin]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const standardsById = useMemo(
    () => new Map(stdState.standards.map(item => [item.id, item])),
    [stdState.standards],
  );

  const settingsFingerprint = exclusionFingerprint(plugin.settings);
  const isStale = Boolean(
    report && (
      !snapshot
      || indexStatus !== 'ready'
      || report.snapshotRevision !== snapshot.revision
      || report.settingsFingerprint !== settingsFingerprint
      || report.standardsRevision !== stdState.revision
    ),
  );

  const runAudit = async (standardIds?: readonly string[], isRecheck = false) => {
    if (!snapshot || indexStatus !== 'ready' || plugin.standardsService.getState().status !== 'ready') return;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    const reqId = ++reqIdRef.current;
    setAuditRunning(true);
    setAuditProgress(null);
    setError(undefined);
    if (!isRecheck) setRecheckMessage(undefined);
    try {
      const next = await plugin.auditService.runAudit(snapshot, {
        requestId: reqId,
        signal: abort.signal,
        standardIds,
        onProgress: (done, total) => {
          if (!abort.signal.aborted && reqId === reqIdRef.current) setAuditProgress({ done, total });
        },
      });
      if (!abort.signal.aborted && reqId === reqIdRef.current) {
        lastTargetRef.current = { standardIds };
        setReport(next);
        if (isRecheck) setRecheckMessage(t('audit.recheckNote', { count: next.issues.length }));
      }
    } catch (err) {
      if (!abort.signal.aborted) setError(issueText(t, issueCode(err, 'scope-invalid')));
    } finally {
      if (reqId === reqIdRef.current) setAuditRunning(false);
    }
  };

  useEffect(() => {
    if (!auditRecheck || auditRecheck === lastRecheckRef.current) return;
    if (!snapshot || indexStatus !== 'ready' || stdState.status !== 'ready') return;
    lastRecheckRef.current = auditRecheck;
    void runAudit(auditRecheck.standardIds, true);
  }, [auditRecheck, snapshot?.revision, indexStatus, stdState.status]);

  const dispatchRepairPlan = async (plan: AuditRepairPlan) => {
    const target = lastTargetRef.current;
    if (!requestScopedPreview || !target || isStale || stdState.status !== 'ready') return;
    setError(undefined);
    try {
      await requestScopedPreview(plan.operation, plan.scope, plan.paths, target);
    } catch (err) {
      setError(issueText(t, issueCode(err, 'audit-no-repair-target')));
    }
  };

  const handleStartRepair = (kind: AuditIssueKind, issues: readonly AuditIssue[], standard: MetadataStandard) => {
    if (kind === 'missing-required') {
      try {
        void dispatchRepairPlan(buildFillRepair(issues, standard));
      } catch (err) {
        setError(issueText(t, issueCode(err, 'audit-no-repair-target')));
      }
      return;
    }
    if (kind === 'nonstandard-key') {
      try {
        void dispatchRepairPlan(buildLegacyKeyRepair(issues, standard));
      } catch (err) {
        setError(issueText(t, issueCode(err, 'audit-no-repair-target')));
      }
      return;
    }
    setFixTarget({ kind, issues, standard });
  };

  const handleToggleEnabled = async (standard: MetadataStandard, checked: boolean) => {
    setError(undefined);
    try {
      await plugin.standardsService.setStandardEnabled(standard.id, checked);
    } catch (err) {
      setError(issueText(t, issueCode(err, 'standards-corrupted')));
    }
  };

  const handleDuplicate = async (standard: MetadataStandard) => {
    setError(undefined);
    try {
      await plugin.standardsService.duplicateStandard(standard.id);
    } catch (err) {
      setError(issueText(t, issueCode(err, 'standard-not-found')));
    }
  };

  const handleDelete = async (standard: MetadataStandard) => {
    if (!(await plugin.confirm(t('standards.deleteConfirm', { name: standard.name })))) return;
    setError(undefined);
    try {
      await plugin.standardsService.deleteStandard(standard.id);
    } catch (err) {
      setError(issueText(t, issueCode(err, 'standard-not-found')));
    }
  };

  const handleConfirmIgnore = async (reason: string) => {
    if (!ignoreTarget) return;
    const target = ignoreTarget;
    setIgnoreTarget(null);
    try {
      await plugin.standardsService.addException({
        standardId: target.standardId,
        notePath: target.notePath,
        fieldKey: target.fieldKey,
        issueKind: target.kind,
        ...(target.kind === 'nonstandard-key' ? { legacyKey: target.legacyKey } : {}),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      if (report && lastTargetRef.current && snapshot && indexStatus === 'ready') {
        void runAudit(lastTargetRef.current.standardIds, false);
      }
    } catch (err) {
      setError(issueText(t, issueCode(err, 'standard-invalid')));
    }
  };

  const readyIndex = Boolean(snapshot && indexStatus === 'ready');
  const storageReady = stdState.status === 'ready';
  const busyWrite = !storageReady || plugin.coordinator.isBusy();
  const enabledCount = stdState.standards.filter(item => item.enabled).length;

  if (!active) return null;
  return <div class="propcraft-page">
    <h2 class="propcraft-page-title">{t('standards.title')}</h2>
    <p class="propcraft-muted">{t('standards.subtitle')}</p>

    {stdState.errorCode ? <div class="propcraft-group propcraft-warn" role="alert">
      {stdState.status === 'corrupted' ? <div>{t('standards.corruptedBanner')}</div> : null}
      <div>{issueText(t, stdState.errorCode)}</div>
      <div class="propcraft-toolbar">
        <button type="button" class="propcraft-btn" onClick={() => { setError(undefined); void plugin.standardsService.reload(); }}>{t('standards.reload')}</button>
      </div>
    </div> : null}

    {!readyIndex ? <div class="propcraft-group" role="status">{t('standards.indexBusy')}</div> : null}
    {error && !stdState.errorCode ? <div class="propcraft-warn" role="alert">{error}</div> : null}

    <div class="propcraft-toolbar">
      <button type="button" class="propcraft-btn mod-cta" disabled={!storageReady || !readyIndex} onClick={() => setShowDraft(true)}>{t('standards.fromDraft')}</button>
      <button type="button" class="propcraft-btn" disabled={!storageReady} onClick={() => setEditorInitial({})}>{t('standards.new')}</button>
      <button type="button" class="propcraft-btn" disabled={!storageReady || !readyIndex || enabledCount === 0 || auditRunning} onClick={() => void runAudit(undefined)}>{t('standards.runAll')}</button>
      <button type="button" class="propcraft-link" disabled={!storageReady} onClick={() => setShowExceptions(true)}>{t('standards.manageExceptions', { count: stdState.exceptions.length })}</button>
    </div>

    {stdState.standards.length === 0 && storageReady ? <div class="propcraft-group propcraft-empty">
      <h3>{t('standards.emptyTitle')}</h3>
      <p>{t('standards.emptyDesc')}</p>
      <div class="propcraft-toolbar" style={{ justifyContent: 'center' }}>
        <button type="button" class="propcraft-btn mod-cta" disabled={!readyIndex} onClick={() => setShowDraft(true)}>{t('standards.fromDraft')}</button>
        <button type="button" class="propcraft-btn" onClick={() => setEditorInitial({})}>{t('standards.new')}</button>
      </div>
    </div> : <div class="propcraft-groups">
      {stdState.standards.map(standard => {
        const requiredCount = standard.fields.filter(f => f.required).length;
        const optionalCount = standard.fields.length - requiredCount;
        const badges = auditBadges(report, standard.id, isStale, t);
        return <div class="propcraft-group propcraft-std-card" key={standard.id}>
          <div class="propcraft-group-head">
            <label class="propcraft-check">
              <input
                type="checkbox"
                checked={standard.enabled}
                disabled={!storageReady}
                onChange={e => void handleToggleEnabled(standard, e.currentTarget.checked)}
              />
              <strong>{standard.name}</strong>
              <span class="propcraft-badge">{standard.enabled ? t('standards.enabled') : t('standards.disabled')}</span>
            </label>
            <div class="propcraft-actions">
              {badges.map(badge => <span key={badge.label} class={`propcraft-badge ${badge.warning ? 'mod-warn' : ''}`}>{badge.label}</span>)}
              <button type="button" class="propcraft-link" disabled={!storageReady || !readyIndex || auditRunning} onClick={() => void runAudit([standard.id])}>{t('standards.action.audit')}</button>
              <button type="button" class="propcraft-link" disabled={!storageReady} onClick={() => setEditorInitial({ standard })}>{t('standards.action.edit')}</button>
              <button type="button" class="propcraft-link" disabled={!storageReady} onClick={() => void handleDuplicate(standard)}>{t('standards.action.duplicate')}</button>
              <button type="button" class="propcraft-link mod-danger" disabled={!storageReady} onClick={() => void handleDelete(standard)}>{t('standards.action.delete')}</button>
            </div>
          </div>
          {standard.description ? <div class="propcraft-muted">{standard.description}</div> : null}
          <div class="propcraft-muted">
            {formatScopeLabel(standard, t)} · {t('standards.rulesSummary', { total: standard.fields.length, required: requiredCount, optional: optionalCount })}
          </div>
        </div>;
      })}
    </div>}

    <AuditResultsView
      plugin={plugin}
      report={report}
      stale={isStale}
      recheckMessage={recheckMessage}
      running={auditRunning}
      progress={auditProgress}
      busyWrite={busyWrite}
      standardsById={standardsById}
      t={t}
      onRerun={() => void runAudit(lastTargetRef.current?.standardIds)}
      onCancelRun={() => { abortRef.current?.abort(); setAuditRunning(false); }}
      onEditStandard={id => {
        const found = standardsById.get(id);
        if (found) setEditorInitial({ standard: found });
      }}
      onIgnoreIssue={issue => setIgnoreTarget(issue)}
      onStartRepair={handleStartRepair}
    />

    {editorInitial ? <StandardEditor
      plugin={plugin}
      snapshot={snapshot}
      initial={editorInitial}
      t={t}
      onClose={() => setEditorInitial(null)}
      onSaved={(saved, runAfter) => {
        setEditorInitial(null);
        if (runAfter && readyIndex) void runAudit([saved.id]);
      }}
    /> : null}

    {showDraft && snapshot ? <StandardDraftWizard
      plugin={plugin}
      snapshot={snapshot}
      t={t}
      onClose={() => setShowDraft(false)}
      onConfirmDraft={(draftScope, draftFields) => {
        setShowDraft(false);
        setEditorInitial({ draftScope, draftFields });
      }}
    /> : null}

    {showExceptions ? <AuditExceptionsDrawer
      plugin={plugin}
      snapshot={snapshot}
      standards={stdState.standards}
      exceptions={stdState.exceptions}
      t={t}
      onClose={() => setShowExceptions(false)}
      onChanged={() => {
        if (report && lastTargetRef.current && readyIndex) {
          void runAudit(lastTargetRef.current.standardIds, false);
        }
      }}
    /> : null}

    {ignoreTarget ? <AddExceptionModal
      issue={ignoreTarget}
      t={t}
      onCancel={() => setIgnoreTarget(null)}
      onConfirm={reason => void handleConfirmIgnore(reason)}
    /> : null}

    {fixTarget ? <AuditFixDialog
      kind={fixTarget.kind}
      issues={fixTarget.issues}
      standard={fixTarget.standard}
      t={t}
      onCancel={() => setFixTarget(null)}
      onSubmit={plan => {
        setFixTarget(null);
        void dispatchRepairPlan(plan);
      }}
    /> : null}
  </div>;
}
