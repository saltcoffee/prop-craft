import type { VaultSnapshot } from '../../domain/models';
import type { ScopeCondition } from '../../domain/scope';
import type { StandardScope } from '../../domain/standard';
import type { Translate } from '../../i18n';

export function StandardScopeEditor({
  scope,
  snapshot,
  keysListId,
  tagsListId,
  t,
  onChange,
}: {
  scope: StandardScope;
  snapshot: VaultSnapshot | null;
  keysListId: string;
  tagsListId: string;
  t: Translate;
  onChange: (scope: StandardScope) => void;
}) {
  const folderOptions = snapshot?.folders ?? [];

  const addCondition = (kind: 'tag' | 'property') => {
    const id = crypto.randomUUID();
    const cond: ScopeCondition = kind === 'tag'
      ? { id, kind, tag: '', operator: 'contains', includeDescendants: false }
      : { id, kind, key: '', operator: 'exists' };
    onChange({ ...scope, conditions: [...scope.conditions, cond] });
  };

  const updateCondition = (condition: ScopeCondition) => {
    onChange({
      ...scope,
      conditions: scope.conditions.map(item => item.id === condition.id ? condition : item),
    });
  };

  return <>
    <div class="propcraft-toolbar">
      <select class="propcraft-input" value={scope.base.kind === 'all' ? 'all' : `folder:${scope.base.path}`} onChange={e => {
        const val = e.currentTarget.value;
        onChange({ ...scope, base: val === 'all' ? { kind: 'all' } : { kind: 'folder', path: val.slice(7), includeSubfolders: true } });
      }}>
        <option value="all">{t('scope.all')}</option>
        {scope.base.kind === 'folder' && !folderOptions.includes(scope.base.path) ? <option value={`folder:${scope.base.path}`}>{scope.base.path}</option> : null}
        {folderOptions.map(folder => <option key={folder} value={`folder:${folder}`}>{folder}/</option>)}
      </select>
      {scope.base.kind === 'folder' ? <label class="propcraft-check">
        <input type="checkbox" checked={scope.base.includeSubfolders} onChange={e => {
          if (scope.base.kind === 'folder') {
            onChange({ ...scope, base: { kind: 'folder', path: scope.base.path, includeSubfolders: e.currentTarget.checked } });
          }
        }} />
        {t('scope.subfolders')}
      </label> : null}
    </div>

    {scope.conditions.map(cond => <div class="propcraft-condition" key={cond.id}>
      {cond.kind === 'tag' ? <>
        <select class="propcraft-input" value={cond.operator} onChange={e => updateCondition({ ...cond, operator: e.currentTarget.value as 'contains' | 'not-contains' })}>
          <option value="contains">{t('scope.contains')}</option>
          <option value="not-contains">{t('scope.notContains')}</option>
        </select>
        <input class="propcraft-input" placeholder="#book" list={tagsListId} value={cond.tag} onInput={e => updateCondition({ ...cond, tag: e.currentTarget.value })} />
        <label class="propcraft-check">
          <input type="checkbox" checked={cond.includeDescendants} onChange={e => updateCondition({ ...cond, includeDescendants: e.currentTarget.checked })} />
          {t('scope.descendants')}
        </label>
      </> : <>
        <input class="propcraft-input" placeholder={t('scope.property')} list={keysListId} value={cond.key} onInput={e => updateCondition({ ...cond, key: e.currentTarget.value })} />
        <select class="propcraft-input" value={cond.operator} onChange={e => {
          const op = e.currentTarget.value as 'exists' | 'missing' | 'empty' | 'equals';
          updateCondition(op === 'equals' ? { ...cond, operator: op, value: '' } : { ...cond, operator: op });
        }}>
          <option value="exists">{t('scope.exists')}</option>
          <option value="missing">{t('scope.missing')}</option>
          <option value="empty">{t('scope.empty')}</option>
          <option value="equals">{t('scope.equals')}</option>
        </select>
        {cond.operator === 'equals' ? <>
          <select class="propcraft-input" value={typeof cond.value} onChange={e => updateCondition({
            ...cond,
            value: e.currentTarget.value === 'boolean' ? false : e.currentTarget.value === 'number' ? NaN : '',
          })}>
            <option value="string">text</option>
            <option value="number">number</option>
            <option value="boolean">boolean</option>
          </select>
          {typeof cond.value === 'boolean'
            ? <select class="propcraft-input" value={String(cond.value)} onChange={e => updateCondition({ ...cond, value: e.currentTarget.value === 'true' })}>
                <option value="false">false</option>
                <option value="true">true</option>
              </select>
            : <input
                class="propcraft-input"
                placeholder={t('scope.value')}
                type={typeof cond.value === 'number' ? 'number' : 'text'}
                value={typeof cond.value === 'number' && !Number.isFinite(cond.value) ? '' : cond.value}
                onInput={e => updateCondition({
                  ...cond,
                  value: typeof cond.value === 'number'
                    ? (e.currentTarget.value.trim() === '' ? NaN : Number(e.currentTarget.value))
                    : e.currentTarget.value,
                })}
              />}
        </> : null}
      </>}
      <button type="button" class="propcraft-link" aria-label={t('scope.remove')} onClick={() => onChange({ ...scope, conditions: scope.conditions.filter(c => c.id !== cond.id) })}>✕</button>
    </div>)}

    <div class="propcraft-toolbar">
      <button type="button" class="propcraft-btn" onClick={() => addCondition('tag')}>{t('scope.addTag')}</button>
      <button type="button" class="propcraft-btn" onClick={() => addCondition('property')}>{t('scope.addProperty')}</button>
    </div>
  </>;
}
