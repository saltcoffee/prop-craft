import { useRef, useState } from 'preact/hooks';
import { RESERVED_KEYS } from '../../constants';
import { issueCode } from '../../domain/errors';
import type { VaultSnapshot } from '../../domain/models';
import { scalarIdentity, type ValueScalar } from '../../domain/property-value';
import type { StandardExpectedType, StandardFieldRule, StandardScope } from '../../domain/standard';
import type { StandardDraft, StandardDraftField } from '../../domain/standard-draft';
import type { Translate } from '../../i18n';
import type PropCraftPlugin from '../../main';
import { issueText } from '../text';
import { displayScalar } from '../value-format';
import { Dialog } from './Dialog';
import { StandardScopeEditor } from './StandardScopeEditor';

export function StandardDraftWizard({
  plugin,
  snapshot,
  t,
  onClose,
  onConfirmDraft,
}: {
  plugin: PropCraftPlugin;
  snapshot: VaultSnapshot;
  t: Translate;
  onClose: () => void;
  onConfirmDraft: (scope: StandardScope, fields: StandardFieldRule[]) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [scope, setScope] = useState<StandardScope>({ base: { kind: 'all' }, conditions: [] });
  const [draft, setDraft] = useState<StandardDraft | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [selectedAllowed, setSelectedAllowed] = useState(() => new Map<string, ValueScalar[]>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const abortRef = useRef<AbortController | null>(null);

  const analyze = async () => {
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setBusy(true);
    setError(undefined);
    try {
      const result = await plugin.auditService.generateDraft(snapshot, scope, {
        requestId: snapshot.revision,
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      setDraft(result);
      setSelectedKeys(new Set());
      setSelectedAllowed(new Map());
      setStep(2);
    } catch (err) {
      if (!abort.signal.aborted) setError(issueText(t, issueCode(err, 'scope-invalid')));
    } finally {
      setBusy(false);
    }
  };

  const toggleField = (key: string, checked: boolean) => {
    setSelectedKeys(cur => {
      const next = new Set(cur);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const toggleSample = (fieldKey: string, scalar: ValueScalar) => {
    const id = scalarIdentity(scalar);
    setSelectedAllowed(cur => {
      const existing = cur.get(fieldKey) ?? [];
      const has = existing.some(item => scalarIdentity(item) === id);
      const next = has ? existing.filter(item => scalarIdentity(item) !== id) : [...existing, scalar];
      return new Map(cur).set(fieldKey, next);
    });
  };

  const proceedToEditor = () => {
    if (!draft) return;
    const chosenFields: StandardFieldRule[] = draft.fields
      .filter(field => selectedKeys.has(field.key))
      .map(field => {
        const expectedType: StandardExpectedType = field.suggestedType === 'mixed' ? 'any' : field.suggestedType;
        const rawAllowed = selectedAllowed.get(field.key) ?? [];
        const compatibleAllowed = rawAllowed.filter(item => {
          if (expectedType === 'any' || expectedType === 'list') return true;
          if (expectedType === 'text' || expectedType === 'date' || expectedType === 'datetime') return item.type === 'text';
          if (expectedType === 'number') return item.type === 'number';
          return item.type === 'boolean';
        });
        return {
          id: `f_${crypto.randomUUID()}`,
          key: field.key,
          required: field.coverage >= 0.8,
          expectedType,
          ...(compatibleAllowed.length > 0 ? { allowedValues: compatibleAllowed } : {}),
        };
      });
    onConfirmDraft(draft.scope, chosenFields);
  };

  const formatTypeCounts = (field: StandardDraftField): string =>
    Object.entries(field.actualTypeCounts)
      .filter(([, count]) => count > 0)
      .map(([type, count]) => `${type}: ${count}`)
      .join(', ');

  return <Dialog drawer title={t('standards.draft.title')} closeLabel={t('common.close')} onClose={() => { abortRef.current?.abort(); onClose(); }}>
    <div class="propcraft-drawer-body">
      {step === 1 ? <>
        <div class="propcraft-section-title">{t('standards.draft.step1')}</div>
        <StandardScopeEditor
          scope={scope}
          snapshot={snapshot}
          keysListId="propcraft-draft-keys"
          tagsListId="propcraft-draft-tags"
          t={t}
          onChange={setScope}
        />
        <datalist id="propcraft-draft-keys">{[...snapshot.properties.keys()].filter(k => !RESERVED_KEYS.has(k.toLowerCase())).map(k => <option key={k} value={k} />)}</datalist>
        <datalist id="propcraft-draft-tags">{[...snapshot.tags.keys()].map(tag => <option key={tag} value={tag} />)}</datalist>
      </> : draft ? <>
        <div class="propcraft-section-title">{t('standards.draft.step2')}</div>
        <div class="propcraft-group">{t('standards.draft.notice')}</div>
        <div class="propcraft-muted">{t('standards.draft.summary', { checkable: draft.checkableCount, uncheckable: draft.uncheckableCount })}</div>
        {draft.fields.length === 0 ? <div class="propcraft-empty">{t('standards.draft.noFields')}</div> : <>
          <div class="propcraft-toolbar">
            <button type="button" class="propcraft-btn" onClick={() => setSelectedKeys(new Set(draft.fields.filter(f => f.coverage >= 0.5).map(f => f.key)))}>{t('standards.draft.select50')}</button>
            <button type="button" class="propcraft-link" onClick={() => setSelectedKeys(new Set())}>{t('standards.draft.clearSelect')}</button>
          </div>
          <div class="propcraft-table-wrap">
            <table class="propcraft-table">
              <thead>
                <tr>
                  <th scope="col">{t('standards.draft.col.use')}</th>
                  <th scope="col">{t('standards.draft.col.key')}</th>
                  <th scope="col" class="num">{t('standards.draft.col.coverage')}</th>
                  <th scope="col">{t('standards.draft.col.types')}</th>
                  <th scope="col">{t('standards.draft.col.samples')}</th>
                </tr>
              </thead>
              <tbody>
                {draft.fields.map(field => {
                  const chosen = selectedAllowed.get(field.key) ?? [];
                  return <tr key={field.key}>
                    <td><input type="checkbox" aria-label={field.key} checked={selectedKeys.has(field.key)} onChange={e => toggleField(field.key, e.currentTarget.checked)} /></td>
                    <td>
                      <strong>{field.key}</strong>
                      {field.declarationConflict && field.declaredType ? <div class="propcraft-warn">{field.declaredType}</div> : null}
                    </td>
                    <td class="num">{field.presentCount}/{draft.checkableCount} ({Math.round(field.coverage * 100)}%)</td>
                    <td>
                      <div>{formatTypeCounts(field)}</div>
                      <div class="propcraft-muted">{t('standards.draft.suggested', { type: field.suggestedType === 'mixed' ? t('standards.draft.mixed') : field.suggestedType })}</div>
                    </td>
                    <td>
                      <div class="propcraft-quick">
                        {field.samples.slice(0, 8).map((sample, sIdx) => {
                          const active = chosen.some(item => scalarIdentity(item) === scalarIdentity(sample.scalar));
                          return <button
                            type="button"
                            key={sIdx}
                            class={`propcraft-btn ${active ? 'mod-cta' : ''}`}
                            aria-pressed={active}
                            onClick={() => {
                              if (!selectedKeys.has(field.key)) toggleField(field.key, true);
                              toggleSample(field.key, sample.scalar);
                            }}
                          >
                            {displayScalar(sample.scalar)} ({sample.noteCount})
                          </button>;
                        })}
                      </div>
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        </>}
      </> : null}
      {error ? <div class="propcraft-warn" role="alert">{error}</div> : null}
    </div>
    <div class="propcraft-drawer-actions">
      <button type="button" class="propcraft-btn" onClick={() => { abortRef.current?.abort(); onClose(); }}>{t('common.cancel')}</button>
      {step === 1
        ? <button type="button" class="propcraft-btn mod-cta" disabled={busy} onClick={() => void analyze()}>{t('standards.draft.next')}</button>
        : <>
          <button type="button" class="propcraft-btn" onClick={() => setStep(1)}>{t('standards.draft.back')}</button>
          <button type="button" class="propcraft-btn mod-cta" disabled={selectedKeys.size === 0} onClick={proceedToEditor}>{t('standards.draft.toEditor')}</button>
        </>}
    </div>
  </Dialog>;
}
