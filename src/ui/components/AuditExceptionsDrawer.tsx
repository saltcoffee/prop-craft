import { useMemo, useState } from 'preact/hooks';
import type { AuditIssue } from '../../domain/audit';
import { issueCode } from '../../domain/errors';
import type { VaultSnapshot } from '../../domain/models';
import type { AuditException, MetadataStandard } from '../../domain/standard';
import type { Translate } from '../../i18n';
import type PropCraftPlugin from '../../main';
import { issueText } from '../text';
import { Dialog } from './Dialog';

export function AuditExceptionsDrawer({
  plugin,
  snapshot,
  standards,
  exceptions,
  t,
  onClose,
  onChanged,
}: {
  plugin: PropCraftPlugin;
  snapshot: VaultSnapshot | null;
  standards: readonly MetadataStandard[];
  exceptions: readonly AuditException[];
  t: Translate;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [filterStandard, setFilterStandard] = useState('all');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const standardNames = useMemo(() => new Map(standards.map(s => [s.id, s.name])), [standards]);
  const existingPaths = useMemo(() => new Set(snapshot?.files.keys() ?? []), [snapshot]);
  const missingCount = useMemo(
    () => snapshot ? exceptions.filter(exc => !existingPaths.has(exc.notePath)).length : 0,
    [exceptions, existingPaths, snapshot],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return exceptions.filter(exc => {
      if (filterStandard !== 'all' && exc.standardId !== filterStandard) return false;
      if (!q) return true;
      return exc.notePath.toLowerCase().includes(q) || exc.fieldKey.toLowerCase().includes(q);
    });
  }, [exceptions, filterStandard, search]);

  const revoke = async (id: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await plugin.standardsService.removeException(id);
      onChanged();
    } catch (err) {
      setError(issueText(t, issueCode(err, 'write-failed')));
    } finally {
      setBusy(false);
    }
  };

  const prune = async () => {
    if (!snapshot) return;
    setBusy(true);
    setError(undefined);
    try {
      const removed = await plugin.standardsService.pruneMissingPathExceptions(existingPaths);
      if (removed > 0) onChanged();
    } catch (err) {
      setError(issueText(t, issueCode(err, 'write-failed')));
    } finally {
      setBusy(false);
    }
  };

  return <Dialog drawer title={t('audit.exceptions.title', { count: exceptions.length })} closeLabel={t('common.close')} onClose={onClose}>
    <div class="propcraft-drawer-body">
      {error ? <div class="propcraft-warn" role="alert">{error}</div> : null}
      <div class="propcraft-toolbar">
        <select class="propcraft-input" aria-label={t('audit.exceptions.filterStandard')} value={filterStandard} onChange={e => setFilterStandard(e.currentTarget.value)}>
          <option value="all">{t('audit.exceptions.allStandards')}</option>
          {standards.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input class="propcraft-input" placeholder={t('audit.exceptions.search')} value={search} onInput={e => setSearch(e.currentTarget.value)} />
      </div>
      {missingCount > 0 ? <div class="propcraft-toolbar">
        <button type="button" class="propcraft-btn" disabled={busy} onClick={() => void prune()}>
          {t('audit.exceptions.prune', { count: missingCount })}
        </button>
      </div> : null}

      {filtered.length === 0 ? <div class="propcraft-empty">{t('audit.exceptions.empty')}</div> : filtered.map(exc => {
        const missing = snapshot ? !existingPaths.has(exc.notePath) : false;
        return <div class="propcraft-group" key={exc.id}>
          <div class="propcraft-group-head">
            <strong class="propcraft-path">{exc.notePath}</strong>
            {missing ? <span class="propcraft-badge mod-warn">{t('audit.exceptions.missingFile')}</span> : null}
          </div>
          <div class="propcraft-muted">
            {standardNames.get(exc.standardId) ?? exc.standardId} · <code>{exc.fieldKey}</code> ({exc.issueKind}{exc.legacyKey ? `: ${exc.legacyKey}` : ''})
          </div>
          {exc.reason ? <div>{exc.reason}</div> : null}
          <div class="propcraft-toolbar">
            {!missing ? <button type="button" class="propcraft-link" onClick={() => void plugin.openNote(exc.notePath)}>{t('audit.action.openNote')}</button> : null}
            <button type="button" class="propcraft-link" disabled={busy} onClick={() => void revoke(exc.id)}>{t('audit.exceptions.revoke')}</button>
          </div>
        </div>;
      })}
    </div>
    <div class="propcraft-drawer-actions">
      <button type="button" class="propcraft-btn" onClick={onClose}>{t('common.close')}</button>
    </div>
  </Dialog>;
}

export function AddExceptionModal({
  issue,
  t,
  onCancel,
  onConfirm,
}: {
  issue: AuditIssue;
  t: Translate;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return <Dialog title={t('audit.ignore.title')} closeLabel={t('common.close')} onClose={onCancel}>
    <div class="propcraft-form">
      <div>{t('audit.ignore.desc', { standard: issue.standardName, path: issue.notePath, field: issue.fieldKey, kind: issue.kind })}</div>
      <div class="propcraft-field">
        <span>{t('audit.ignore.reason')}</span>
        <input class="propcraft-input" placeholder={t('audit.ignore.reasonPlaceholder')} value={reason} onInput={e => setReason(e.currentTarget.value)} />
      </div>
    </div>
    <div class="propcraft-dialog-actions">
      <button type="button" class="propcraft-btn" onClick={onCancel}>{t('common.cancel')}</button>
      <button type="button" class="propcraft-btn mod-cta" onClick={() => onConfirm(reason)}>{t('audit.ignore.confirm')}</button>
    </div>
  </Dialog>;
}
