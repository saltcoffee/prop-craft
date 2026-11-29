import { useEffect, useState } from 'preact/hooks';
import { RESERVED_KEYS } from '../../constants';
import { issueCode } from '../../domain/errors';
import type { VaultSnapshot } from '../../domain/models';
import { scalarIdentity, type ValueScalar, type ValueTarget } from '../../domain/property-value';
import type { ScopeResult } from '../../domain/scope';
import {
  normalizeDeclaredType,
  STANDARD_EXPECTED_TYPES,
  standardToScopeQuery,
  type MetadataStandard,
  type StandardExpectedType,
  type StandardFieldRule,
  type StandardScope,
} from '../../domain/standard';
import { parseDecimal } from '../../domain/value-conversion';
import type { Translate } from '../../i18n';
import type PropCraftPlugin from '../../main';
import { issueText } from '../text';
import { displayScalar } from '../value-format';
import { Dialog } from './Dialog';
import { StandardScopeEditor } from './StandardScopeEditor';

interface EditableRule {
  id: string;
  key: string;
  required: boolean;
  expectedType: StandardExpectedType;
  allowedValues: ValueScalar[];
  hasDefault: boolean;
  defaultType: 'text' | 'number' | 'checkbox' | 'list';
  defaultText: string;
  legacyKeys: string[];
}

function ruleToEditable(rule: StandardFieldRule): EditableRule {
  let hasDefault = false;
  let defaultType: EditableRule['defaultType'] = 'text';
  let defaultText = '';
  if (rule.defaultValue) {
    hasDefault = true;
    if (rule.defaultValue.type === 'list') {
      defaultType = 'list';
      defaultText = rule.defaultValue.value.map(item => String(item.value)).join('\n');
    } else if (rule.defaultValue.type === 'boolean') {
      defaultType = 'checkbox';
      defaultText = String(rule.defaultValue.value);
    } else if (rule.defaultValue.type === 'number') {
      defaultType = 'number';
      defaultText = displayScalar(rule.defaultValue);
    } else {
      defaultType = 'text';
      defaultText = rule.defaultValue.value;
    }
  }
  return {
    id: rule.id,
    key: rule.key,
    required: rule.required,
    expectedType: rule.expectedType,
    allowedValues: rule.allowedValues ? [...rule.allowedValues] : [],
    hasDefault,
    defaultType,
    defaultText,
    legacyKeys: rule.legacyKeys ? [...rule.legacyKeys] : [],
  };
}

function emptyEditableRule(): EditableRule {
  return {
    id: `f_${crypto.randomUUID()}`,
    key: '',
    required: true,
    expectedType: 'text',
    allowedValues: [],
    hasDefault: false,
    defaultType: 'text',
    defaultText: '',
    legacyKeys: [],
  };
}

function parseScalarInput(type: 'text' | 'number' | 'checkbox', text: string): ValueScalar | null {
  if (type === 'text') return { type: 'text', value: text };
  if (type === 'checkbox') {
    if (text === 'true') return { type: 'boolean', value: true };
    if (text === 'false') return { type: 'boolean', value: false };
    return null;
  }
  if (!text.trim()) return null;
  const parsed = parseDecimal(text);
  return parsed.ok && typeof parsed.value === 'number' ? { type: 'number', value: parsed.value } : null;
}

function buildDefaultTarget(rule: EditableRule): ValueTarget | undefined {
  if (!rule.hasDefault) return undefined;
  if (rule.defaultType === 'list') {
    const members = rule.defaultText.split('\n').map(line => line.trim()).filter(Boolean).map(value => ({ type: 'text' as const, value }));
    return { type: 'list', value: members };
  }
  const parsed = parseScalarInput(rule.defaultType, rule.defaultText);
  if (!parsed) throw new Error('standard-default-invalid');
  return parsed;
}

export interface StandardEditorInitial {
  standard?: MetadataStandard;
  draftName?: string;
  draftScope?: StandardScope;
  draftFields?: StandardFieldRule[];
}

export function StandardEditor({
  plugin,
  snapshot,
  initial,
  t,
  onClose,
  onSaved,
}: {
  plugin: PropCraftPlugin;
  snapshot: VaultSnapshot | null;
  initial: StandardEditorInitial;
  t: Translate;
  onClose: () => void;
  onSaved: (standard: MetadataStandard, runAuditAfter: boolean) => void;
}) {
  const editing = initial.standard;
  const [name, setName] = useState(editing?.name ?? initial.draftName ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [scope, setScope] = useState<StandardScope>(() =>
    structuredClone(editing?.scope ?? initial.draftScope ?? { base: { kind: 'all' }, conditions: [] }),
  );
  const [rules, setRules] = useState<EditableRule[]>(() => {
    const source = editing?.fields ?? initial.draftFields;
    return source && source.length > 0 ? source.map(ruleToEditable) : [emptyEditableRule()];
  });
  const [allowedDraft, setAllowedDraft] = useState<Record<string, { type: 'text' | 'number' | 'checkbox'; text: string }>>({});
  const [legacyDraft, setLegacyDraft] = useState<Record<string, string>>({});
  const [scopeEval, setScopeEval] = useState<ScopeResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!snapshot) { setScopeEval(null); return; }
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void plugin.scopeService.evaluate(standardToScopeQuery(scope), snapshot, {
        requestId: snapshot.revision,
        signal: abort.signal,
      }).then(res => {
        if (!abort.signal.aborted) setScopeEval(res);
      }).catch(() => {
        if (!abort.signal.aborted) setScopeEval(null);
      });
    }, 120);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [scope, snapshot, plugin]);

  const updateRule = (id: string, patch: Partial<EditableRule>) => {
    setRules(current => current.map(rule => rule.id === id ? { ...rule, ...patch } : rule));
  };

  const addAllowedValue = (rule: EditableRule) => {
    const draft = allowedDraft[rule.id] ?? {
      type: rule.expectedType === 'number' ? 'number' : rule.expectedType === 'checkbox' ? 'checkbox' : 'text',
      text: '',
    };
    const scalar = parseScalarInput(draft.type, draft.text);
    if (!scalar) { setError(issueText(t, 'standard-invalid')); return; }
    if (rule.allowedValues.some(item => scalarIdentity(item) === scalarIdentity(scalar))) return;
    setError(undefined);
    updateRule(rule.id, { allowedValues: [...rule.allowedValues, scalar] });
    setAllowedDraft(current => ({ ...current, [rule.id]: { ...draft, text: '' } }));
  };

  const addLegacyKey = (rule: EditableRule) => {
    const raw = (legacyDraft[rule.id] ?? '').trim();
    if (!raw) return;
    if (RESERVED_KEYS.has(raw.toLowerCase())) {
      setError(issueText(t, 'reserved-key'));
      return;
    }
    if (!rule.legacyKeys.includes(raw)) {
      updateRule(rule.id, { legacyKeys: [...rule.legacyKeys, raw] });
    }
    setError(undefined);
    setLegacyDraft(current => ({ ...current, [rule.id]: '' }));
  };

  const submit = async (runAuditAfter: boolean) => {
    setError(undefined);
    try {
      const fields: StandardFieldRule[] = rules.map(rule => {
        const defaultValue = buildDefaultTarget(rule);
        return {
          id: rule.id,
          key: rule.key.trim(),
          required: rule.required,
          expectedType: rule.expectedType,
          ...(rule.allowedValues.length > 0 ? { allowedValues: rule.allowedValues } : {}),
          ...(defaultValue ? { defaultValue } : {}),
          ...(rule.legacyKeys.length > 0 ? { legacyKeys: rule.legacyKeys } : {}),
        };
      });
      const payload = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        enabled,
        scope,
        fields,
      };
      setSaving(true);
      const saved = editing
        ? await plugin.standardsService.updateStandard(editing.id, payload)
        : await plugin.standardsService.createStandard(payload);
      onSaved(saved, runAuditAfter);
    } catch (err) {
      if (err instanceof Error && err.message === 'standard-default-invalid') {
        setError(issueText(t, 'standard-default-invalid'));
      } else {
        setError(issueText(t, issueCode(err, 'standard-invalid')));
      }
    } finally {
      setSaving(false);
    }
  };

  return <Dialog drawer title={editing ? t('standards.editor.editTitle') : t('standards.editor.createTitle')} closeLabel={t('common.close')} onClose={onClose}>
    <div class="propcraft-drawer-body">
      <div class="propcraft-field">
        <span>{t('standards.editor.name')}</span>
        <input class="propcraft-input" placeholder={t('standards.editor.namePlaceholder')} value={name} onInput={e => setName(e.currentTarget.value)} />
      </div>
      <div class="propcraft-field">
        <span>{t('standards.editor.desc')}</span>
        <input class="propcraft-input" placeholder={t('standards.editor.descPlaceholder')} value={description} onInput={e => setDescription(e.currentTarget.value)} />
      </div>
      <label class="propcraft-check">
        <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.currentTarget.checked)} />
        {t('standards.editor.enabled')}
      </label>

      <div class="propcraft-group">
        <div class="propcraft-section-title">{t('standards.editor.scopeTitle')}</div>
        <StandardScopeEditor
          scope={scope}
          snapshot={snapshot}
          keysListId="propcraft-std-keys"
          tagsListId="propcraft-std-tags"
          t={t}
          onChange={setScope}
        />
        {scopeEval ? <div class="propcraft-muted">{t('standards.editor.scopePreview', { effective: scopeEval.summary.effective, unknown: scopeEval.summary.unknown })}</div> : null}
      </div>

      <datalist id="propcraft-std-keys">{[...(snapshot?.properties.keys() ?? [])].filter(k => !RESERVED_KEYS.has(k.toLowerCase())).map(k => <option key={k} value={k} />)}</datalist>
      <datalist id="propcraft-std-tags">{[...(snapshot?.tags.keys() ?? [])].map(tag => <option key={tag} value={tag} />)}</datalist>

      <div class="propcraft-section-title">{t('standards.editor.fieldsTitle')}</div>
      {rules.map((rule, index) => {
        const declared = rule.key.trim() ? plugin.getDeclaredType(rule.key.trim()) : undefined;
        const normalizedDeclared = declared ? normalizeDeclaredType(declared) : null;
        const hasDeclWarn = Boolean(declared && rule.expectedType !== 'any' && normalizedDeclared !== rule.expectedType);
        const allowTypeDraft = allowedDraft[rule.id] ?? {
          type: rule.expectedType === 'number' ? 'number' : rule.expectedType === 'checkbox' ? 'checkbox' : 'text',
          text: '',
        };
        return <div class="propcraft-group propcraft-std-rule" key={rule.id}>
          <div class="propcraft-group-head">
            <strong>#{index + 1} {rule.key || t('standards.editor.keyPlaceholder')}</strong>
            {rules.length > 1 ? <button type="button" class="propcraft-link mod-danger" onClick={() => setRules(cur => cur.filter(r => r.id !== rule.id))}>{t('standards.editor.removeField')}</button> : null}
          </div>

          <div class="propcraft-toolbar">
            <input class="propcraft-input" list="propcraft-std-keys" placeholder={t('standards.editor.keyPlaceholder')} value={rule.key} onInput={e => updateRule(rule.id, { key: e.currentTarget.value })} />
            <label class="propcraft-check"><input type="radio" name={`req_${rule.id}`} checked={rule.required} onChange={() => updateRule(rule.id, { required: true })} />{t('standards.editor.required')}</label>
            <label class="propcraft-check"><input type="radio" name={`req_${rule.id}`} checked={!rule.required} onChange={() => updateRule(rule.id, { required: false })} />{t('standards.editor.optional')}</label>
            <select class="propcraft-input" aria-label={t('standards.editor.expectedType')} value={rule.expectedType} onChange={e => {
              const expectedType = e.currentTarget.value as StandardExpectedType;
              const nextDefaultType: EditableRule['defaultType'] = expectedType === 'number' ? 'number' : expectedType === 'checkbox' ? 'checkbox' : expectedType === 'list' ? 'list' : 'text';
              updateRule(rule.id, { expectedType, defaultType: nextDefaultType });
            }}>
              {STANDARD_EXPECTED_TYPES.map(type => <option key={type} value={type}>{t(`standards.editor.type.${type}`)}</option>)}
            </select>
          </div>

          {hasDeclWarn && declared ? <div class="propcraft-warn" role="status">
            {t('standards.editor.declarationWarn', { key: rule.key.trim(), declared, expected: rule.expectedType })}
          </div> : null}

          <div class="propcraft-field">
            <span>{t('standards.editor.allowedTitle')}</span>
            {rule.allowedValues.length > 0 ? <div class="propcraft-quick">
              {rule.allowedValues.map((val, vIdx) => <span class="propcraft-badge" key={vIdx}>
                {displayScalar(val)} ({val.type})
                <button type="button" class="propcraft-link" aria-label={t('common.close')} onClick={() => updateRule(rule.id, { allowedValues: rule.allowedValues.filter((_, i) => i !== vIdx) })}>✕</button>
              </span>)}
            </div> : null}
            <div class="propcraft-toolbar">
              <select class="propcraft-input" value={allowTypeDraft.type} onChange={e => setAllowedDraft(cur => ({ ...cur, [rule.id]: { ...allowTypeDraft, type: e.currentTarget.value as 'text' | 'number' | 'checkbox' } }))}>
                <option value="text">text</option><option value="number">number</option><option value="checkbox">checkbox</option>
              </select>
              {allowTypeDraft.type === 'checkbox'
                ? <select class="propcraft-input" value={allowTypeDraft.text} onChange={e => setAllowedDraft(cur => ({ ...cur, [rule.id]: { ...allowTypeDraft, text: e.currentTarget.value } }))}><option value="">—</option><option value="true">true</option><option value="false">false</option></select>
                : <input class="propcraft-input" placeholder={t('standards.editor.allowedValue')} value={allowTypeDraft.text} onInput={e => setAllowedDraft(cur => ({ ...cur, [rule.id]: { ...allowTypeDraft, text: e.currentTarget.value } }))} />}
              <button type="button" class="propcraft-btn" onClick={() => addAllowedValue(rule)}>{t('standards.editor.allowedAdd')}</button>
            </div>
          </div>

          <div class="propcraft-field">
            <span>{t('standards.editor.defaultTitle')}</span>
            <div class="propcraft-muted">{t('standards.editor.defaultHint')}</div>
            <div class="propcraft-toolbar">
              <label class="propcraft-check">
                <input type="checkbox" checked={rule.hasDefault} onChange={e => updateRule(rule.id, { hasDefault: e.currentTarget.checked })} />
                {t('standards.editor.defaultType')}
              </label>
              {rule.hasDefault ? <>
                <select class="propcraft-input" value={rule.defaultType} onChange={e => updateRule(rule.id, { defaultType: e.currentTarget.value as EditableRule['defaultType'], defaultText: '' })}>
                  <option value="text">text</option><option value="number">number</option><option value="checkbox">checkbox</option><option value="list">list</option>
                </select>
                {rule.defaultType === 'list'
                  ? <textarea class="propcraft-input" placeholder={t('standards.editor.defaultListPlaceholder')} value={rule.defaultText} onInput={e => updateRule(rule.id, { defaultText: e.currentTarget.value })} />
                  : rule.defaultType === 'checkbox'
                    ? <select class="propcraft-input" value={rule.defaultText} onChange={e => updateRule(rule.id, { defaultText: e.currentTarget.value })}><option value="">—</option><option value="true">true</option><option value="false">false</option></select>
                    : <input class="propcraft-input" value={rule.defaultText} onInput={e => updateRule(rule.id, { defaultText: e.currentTarget.value })} />}
                <button type="button" class="propcraft-link" onClick={() => updateRule(rule.id, { hasDefault: false, defaultText: '' })}>{t('standards.editor.defaultClear')}</button>
              </> : null}
            </div>
          </div>

          <div class="propcraft-field">
            <span>{t('standards.editor.legacyTitle')}</span>
            {rule.legacyKeys.length > 0 ? <div class="propcraft-quick">
              {rule.legacyKeys.map(lk => <span class="propcraft-badge" key={lk}>
                {lk}
                <button type="button" class="propcraft-link" aria-label={t('common.close')} onClick={() => updateRule(rule.id, { legacyKeys: rule.legacyKeys.filter(item => item !== lk) })}>✕</button>
              </span>)}
            </div> : null}
            <div class="propcraft-toolbar">
              <input class="propcraft-input" placeholder={t('standards.editor.legacyPlaceholder')} value={legacyDraft[rule.id] ?? ''} onInput={e => setLegacyDraft(cur => ({ ...cur, [rule.id]: e.currentTarget.value }))} />
              <button type="button" class="propcraft-btn" onClick={() => addLegacyKey(rule)}>{t('standards.editor.legacyAdd')}</button>
            </div>
          </div>
        </div>;
      })}

      <div class="propcraft-toolbar">
        <button type="button" class="propcraft-btn" onClick={() => setRules(cur => [...cur, emptyEditableRule()])}>{t('standards.editor.addField')}</button>
      </div>
      <div class="propcraft-muted">{t('standards.editor.noWriteNote')}</div>
      {error ? <div class="propcraft-warn" role="alert">{error}</div> : null}
    </div>

    <div class="propcraft-drawer-actions">
      <button type="button" class="propcraft-btn" onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" class="propcraft-btn" disabled={saving} onClick={() => void submit(false)}>{t('standards.editor.save')}</button>
      <button type="button" class="propcraft-btn mod-cta" disabled={saving} onClick={() => void submit(true)}>{t('standards.editor.saveAndAudit')}</button>
    </div>
  </Dialog>;
}
