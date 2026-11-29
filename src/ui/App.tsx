import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ChangeOperation } from '../domain/models';
import type { PreviewDecisionPatch, PreviewView } from '../domain/preview';
import { allNotesScope, type ScopeQuery, type ScopeResult } from '../domain/scope';
import { OperationError, issueCode, type IssueCode } from '../domain/errors';
import { exclusionFingerprint } from '../application/exclude';
import type { TextKey } from '../i18n';
import type PropCraftPlugin from '../main';
import { PreviewDrawer } from './components/PreviewDrawer';
import { ScopeBar } from './components/ScopeBar';
import { OperationPanel } from './components/OperationPanel';
import { Overview } from './pages/Overview';
import { PropertyGrid } from './pages/PropertyGrid';
import { PropertyValueWorkbench } from './pages/PropertyValueWorkbench';
import { TagGrid } from './pages/TagGrid';
import { BulkWizard } from './pages/BulkWizard';
import { StandardsPage } from './pages/StandardsPage';
import { History } from './pages/History';
import type { AuditTarget, PageProps, TabKey } from './types';
import { issueText } from './text';
const TABS: TabKey[] = ['overview', 'properties', 'tags', 'bulk', 'standards', 'history'];
const TAB_LABEL: Record<TabKey, TextKey> = { overview: 'tab.overview', properties: 'tab.properties', tags: 'tab.tags', bulk: 'tab.bulk', standards: 'tab.standards', history: 'tab.history' };

export function App({ plugin }: { plugin: PropCraftPlugin }) {
  const t = plugin.t;
  const [, renderNotification] = useState(0);
  const [snapshot, setSnapshot] = useState(plugin.store.get()), [status, setStatus] = useState(plugin.store.status());
  const [tab, setTab] = useState<TabKey>('overview'), [query, setQuery] = useState<ScopeQuery>(allNotesScope);
  const [scope, setScope] = useState<ScopeResult | null>(null), [scopeBusy, setScopeBusy] = useState(true), [scopeError, setScopeError] = useState<IssueCode>();
  const [preview, setPreview] = useState<PreviewView | null>(null), [previewBusy, setPreviewBusy] = useState(false);
  const [operation, setOperation] = useState(plugin.coordinator.getState()), [error, setError] = useState<IssueCode>();
  const [valueKey, setValueKey] = useState<string | null>(null);
  const [auditRecheck, setAuditRecheck] = useState<AuditTarget>();
  const mounted = useRef(true);
  const previewRef = useRef(preview), action = useRef(false), createRequest = useRef(0), previewAbort = useRef<AbortController | null>(null);
  const auditPreview = useRef<{ id: string; target: AuditTarget } | null>(null);
  const auditTransactions = useRef(new Map<string, AuditTarget>());
  const awaitingAuditSyncRef = useRef<{ baselineRevision: number; settled: boolean; target: AuditTarget } | null>(null);
  previewRef.current = preview;
  const ready = Boolean(scope && snapshot && scope.queryFingerprint === JSON.stringify(query) && scope.snapshotRevision === snapshot.revision && scope.settingsFingerprint === exclusionFingerprint(plugin.settings) && status === 'ready' && !scopeBusy && !scopeError);
  const current = useRef({ query, ready }); current.current = { query, ready };
  const fingerprint = exclusionFingerprint(plugin.settings);
  const lastValidity = useRef('');
  useEffect(() => {
    mounted.current = true;
    let recoveryBaseline: number | null = null;
    const currentRevision = () => plugin.store.get()?.revision ?? 0;
    const syncAudit = () => {
      const awaiting = awaitingAuditSyncRef.current;
      if (awaiting?.settled && plugin.store.status() === 'ready' && currentRevision() > awaiting.baselineRevision) {
        awaitingAuditSyncRef.current = null;
        setAuditRecheck({ ...awaiting.target });
      }
    };
    const unsub = plugin.store.subscribe(() => {
      setSnapshot(plugin.store.get()); setStatus(plugin.store.status()); renderNotification(value => value + 1);
      syncAudit();
    });
    const unsubOperations = plugin.coordinator.subscribe(state => {
      const awaiting = awaitingAuditSyncRef.current;
      if (state.kind === 'result' && awaiting && !awaiting.settled) {
        auditTransactions.current.set(state.result.transactionId, awaiting.target);
        awaitingAuditSyncRef.current = state.result.items.some(item => item.status === 'applied')
          ? { ...awaiting, settled: true }
          : null;
      } else if (state.kind === 'recovering') {
        recoveryBaseline = currentRevision();
      } else if (state.kind === 'recovery-result') {
        const target = auditTransactions.current.get(state.result.transactionId);
        if (recoveryBaseline !== null && target && state.result.items.some(item => item.kind === 'restored')) {
          awaitingAuditSyncRef.current = { baselineRevision: recoveryBaseline, settled: true, target };
        }
        recoveryBaseline = null;
      } else if (state.kind === 'idle' || state.kind === 'recovery-required') {
        recoveryBaseline = null;
        if (awaiting && !awaiting.settled) awaitingAuditSyncRef.current = null;
      }
      setOperation(state);
      syncAudit();
    });
    return () => { mounted.current = false; unsub(); unsubOperations(); previewAbort.current?.abort(); if (previewRef.current) plugin.planner.discard(previewRef.current.id); };
  }, [plugin]);
  useEffect(() => {
    const abort = new AbortController();
    setScopeBusy(true); setScopeError(undefined);
    const timer = window.setTimeout(() => {
      if (!snapshot || status !== 'ready') return;
      void plugin.scopeService.evaluate(query, snapshot, { requestId: snapshot.revision, signal: abort.signal }).then(result => {
        if (!abort.signal.aborted) { setScope(result); setScopeBusy(false); }
      }).catch(error => { if (!abort.signal.aborted) { setScopeError(issueCode(error, 'scope-invalid')); setScopeBusy(false); } });
    }, 100);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [query, snapshot, status, fingerprint, plugin]);
  const scopedSnapshot = useMemo(() => snapshot && scope ? plugin.scopeService.aggregate(snapshot, scope) : null, [snapshot, scope, plugin]);
  const fail = (error: unknown) => { const code = issueCode(error, 'journal-unavailable'); setError(code); plugin.notify(issueText(t, code)); };
  const changeScope = (next: ScopeQuery) => {
    previewAbort.current?.abort(); previewAbort.current = null; createRequest.current++;
    auditPreview.current = null;
    if (previewRef.current) plugin.planner.discard(previewRef.current.id);
    previewRef.current = null; action.current = false; setPreview(null); setPreviewBusy(false);
    current.current = { query: next, ready: false }; setQuery(next);
  };
  const cancelPreview = () => {
    previewAbort.current?.abort();
    previewAbort.current = null;
    createRequest.current++;
    auditPreview.current = null;
    if (previewRef.current) {
      plugin.planner.discard(previewRef.current.id);
      previewRef.current = null;
    }
    action.current = false;
    setPreview(null);
    setPreviewBusy(false);
  };
  const requestPreview = async (intent: ChangeOperation) => {
    if (!current.current.ready || plugin.coordinator.isBusy()) { fail(new OperationError('scope-invalid')); return; }
    previewAbort.current?.abort(); const abort = new AbortController(); previewAbort.current = abort;
    const request = ++createRequest.current; setPreviewBusy(true); setError(undefined);
    try {
      const view = await plugin.planner.createPreview({ operation: intent, scope: current.current.query }, abort.signal);
      if (abort.signal.aborted || request !== createRequest.current) { plugin.planner.discard(view.id); return; }
      if (previewRef.current) plugin.planner.discard(previewRef.current.id);
      auditPreview.current = null;
      setPreview(view);
    } catch (error) { if (!abort.signal.aborted) fail(error); }
    finally { if (request === createRequest.current) setPreviewBusy(false); }
  };
  const requestScopedPreview = async (intent: ChangeOperation, targetScope: ScopeQuery, paths: readonly string[], auditTarget: AuditTarget) => {
    if (paths.length === 0 || status !== 'ready' || plugin.coordinator.isBusy()) { fail(new OperationError('audit-no-repair-target')); return; }
    previewAbort.current?.abort(); const abort = new AbortController(); previewAbort.current = abort;
    const request = ++createRequest.current; setPreviewBusy(true); setError(undefined);
    try {
      const view = await plugin.planner.createPreview({ operation: intent, scope: targetScope }, abort.signal, { paths });
      if (abort.signal.aborted || request !== createRequest.current) { plugin.planner.discard(view.id); return; }
      if (previewRef.current) plugin.planner.discard(previewRef.current.id);
      auditPreview.current = { id: view.id, target: auditTarget };
      setPreview(view);
    } catch (error) { if (!abort.signal.aborted) fail(error); }
    finally { if (request === createRequest.current) setPreviewBusy(false); }
  };
  useEffect(() => {
    if (!preview || previewBusy || action.current) return;
    const key = `${preview.id}:${snapshot?.revision}:${fingerprint}`;
    if (lastValidity.current === key) return;
    lastValidity.current = key;
    const previewId = preview.id;
    const request = ++createRequest.current;
    action.current = true; setPreviewBusy(true);
    void plugin.planner.refreshValidity(preview.id, preview.revision)
      .then(view => {
        if (mounted.current && request === createRequest.current && previewRef.current?.id === previewId) {
          setPreview(view);
        }
      })
      .catch(err => {
        if (mounted.current && request === createRequest.current && previewRef.current?.id === previewId) {
          fail(err);
        }
      })
      .finally(() => {
        if (request === createRequest.current) {
          action.current = false;
          setPreviewBusy(false);
        }
      });
  }, [preview?.id, snapshot?.revision, fingerprint, previewBusy]);
  const revise = async (patches: readonly PreviewDecisionPatch[]) => {
    const view = previewRef.current;
    if (action.current || !view) return;
    const previewId = view.id;
    const request = ++createRequest.current;
    action.current = true; setPreviewBusy(true);
    try {
      const next = await plugin.planner.revisePreview(view.id, view.revision, patches);
      if (mounted.current && request === createRequest.current && previewRef.current?.id === previewId) {
        setPreview(next);
      }
    } catch (error) {
      if (mounted.current && request === createRequest.current && previewRef.current?.id === previewId) {
        fail(error);
      }
    } finally {
      if (request === createRequest.current) {
        action.current = false;
        setPreviewBusy(false);
      }
    }
  };
  const rebuild = async (staleOnly = false) => {
    if (action.current || !previewRef.current) return;
    action.current = true; setPreviewBusy(true);
    const id = previewRef.current.id;
    const request = ++createRequest.current;
    previewAbort.current?.abort(); const abort = new AbortController(); previewAbort.current = abort;
    try {
      const view = await plugin.planner.recreate(id, staleOnly, abort.signal);
      if (abort.signal.aborted || request !== createRequest.current || !mounted.current) {
        plugin.planner.discard(view.id);
        return;
      }
      plugin.planner.discard(id);
      if (auditPreview.current?.id === id) auditPreview.current = { ...auditPreview.current, id: view.id };
      setPreview(view);
    } catch (error) { if (!abort.signal.aborted) fail(error); }
    finally {
      if (request === createRequest.current) {
        action.current = false;
        setPreviewBusy(false);
      }
    }
  };
  const apply = async () => {
    const view = previewRef.current;
    if (action.current || !view) return;
    createRequest.current++;
    const target = auditPreview.current?.id === view.id ? auditPreview.current.target
      : view.retryOf ? auditTransactions.current.get(view.retryOf) : undefined;
    auditPreview.current = null;
    if (target) awaitingAuditSyncRef.current = { baselineRevision: plugin.store.get()?.revision ?? 0, settled: false, target };
    action.current = true; previewRef.current = null; setPreview(null);
    try { await plugin.coordinator.apply(view.id, view.revision); }
    catch (error) { if (target) awaitingAuditSyncRef.current = null; fail(error); }
    finally { action.current = false; }
  };
  const pageProps: PageProps = { plugin, snapshot: tab === 'overview' || tab === 'history' ? snapshot : scopedSnapshot, sourceSnapshot: snapshot, scope, canPreview: ready && !previewBusy && !plugin.coordinator.isBusy(), t, requestPreview, requestScopedPreview, setTab, onOpenValues: key => setValueKey(key), auditRecheck, indexStatus: status };
  return <div class="propcraft">
    <div class="propcraft-topbar"><div class="propcraft-tabs">{TABS.map(key => <button key={key} class={`propcraft-tab ${tab === key ? 'is-active' : ''}`} onClick={() => { setValueKey(null); setTab(key); }}>{t(TAB_LABEL[key])}</button>)}</div>
      <div class="propcraft-topbar-actions"><span class="propcraft-status">{status === 'indexing' ? t('overview.indexing') : status === 'stale' ? t('overview.stale') : t('overview.ready')}</span><button class="propcraft-btn" onClick={() => plugin.reindex()}>{t('overview.reindex')}</button></div></div>
    {operation.kind === 'recovery-required' ? <div class="propcraft-warn" role="status">{t('execute.required')} <button class="propcraft-link" onClick={() => setTab('history')}>{t('tab.history')}</button></div> : null}
    {error ? <div class="propcraft-warn" role="alert">{issueText(t, error)} <button class="propcraft-link" onClick={() => setTab('history')}>{t('tab.history')}</button><button class="propcraft-link" onClick={() => plugin.openSettings()}>{t('journal.capacity.settings')}</button><button class="propcraft-link" onClick={() => setError(undefined)}>{t('common.close')}</button></div> : null}
    {tab !== 'overview' && tab !== 'history' && tab !== 'standards' ? <ScopeBar query={query} result={scope} snapshot={snapshot} busy={!ready && !scopeError} error={scopeError} onChange={changeScope} plugin={plugin} t={t} /> : null}
    {previewBusy && !preview ? <div class="propcraft-toolbar" role="status" aria-live="polite"><span>{t('preview.updating')}</span><button type="button" class="propcraft-btn" onClick={cancelPreview}>{t('common.cancel')}</button></div> : null}
    <div class="propcraft-main">
      {tab === 'overview' ? <Overview {...pageProps} /> : null}{tab === 'properties' ? (valueKey ? <PropertyValueWorkbench plugin={plugin} snapshot={snapshot} scope={scope} keyName={valueKey} t={t} canPreview={ready && !previewBusy && !plugin.coordinator.isBusy()} requestPreview={requestPreview} onBack={() => setValueKey(null)} /> : <PropertyGrid {...pageProps} />) : null}{tab === 'tags' ? <TagGrid {...pageProps} /> : null}{tab === 'bulk' ? <BulkWizard {...pageProps} /> : null}{tab === 'history' ? <History {...pageProps} /> : null}
      <StandardsPage {...pageProps} snapshot={snapshot} active={tab === 'standards'} />
    </div>
    {preview ? <PreviewDrawer plan={preview} t={t} plugin={plugin} busy={previewBusy} dataUpdated={preview.snapshotRevision !== snapshot?.revision} onRevise={patches => void revise(patches)} onApply={() => void apply()} onCancel={cancelPreview} onRebuild={onlyStale => void rebuild(onlyStale)} /> : null}
    <OperationPanel key={operation.kind === 'result' || operation.kind === 'recovery-result' ? operation.result.transactionId : operation.kind} state={operation} plugin={plugin} t={t} onPreview={view => { if (mounted.current) setPreview(view); else plugin.planner.discard(view.id); }} />
  </div>;
}
