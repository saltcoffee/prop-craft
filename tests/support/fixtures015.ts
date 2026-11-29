import fixtures from '../fixtures/0.1.5/notes.json';
import type { StandardInput } from '../../src/application/StandardsService';
import { StandardsService } from '../../src/application/StandardsService';
import { AuditService } from '../../src/application/AuditService';
import { ScopeService } from '../../src/application/ScopeService';
import { ObsidianStandardsStore } from '../../src/infrastructure/ObsidianStandardsStore';
import { batchServices, type MemoryVault } from './vault';

export function load015Fixtures(vault: MemoryVault): void {
  for (const note of fixtures.notes) vault.setText(note.path, note.content);
  vault.config.set('types.json', JSON.stringify({
    types: {
      rating: 'number',
      status: 'text',
      author: 'multitext',
    },
  }));
}

export const BOOKS_STANDARD_INPUT: StandardInput = {
  name: '阅读笔记',
  description: 'Books 目录下带 #book 的阅读笔记',
  enabled: true,
  scope: {
    base: { kind: 'folder', path: 'Books', includeSubfolders: true },
    conditions: [
      { id: 'c_book', kind: 'tag', tag: '#book', operator: 'contains', includeDescendants: true },
    ],
  },
  fields: [
    {
      id: 'f_author',
      key: 'author',
      required: true,
      expectedType: 'list',
      legacyKeys: ['作者'],
    },
    {
      id: 'f_status',
      key: 'status',
      required: true,
      expectedType: 'text',
      allowedValues: [
        { type: 'text', value: 'unread' },
        { type: 'text', value: 'reading' },
        { type: 'text', value: 'done' },
      ],
      defaultValue: { type: 'text', value: 'unread' },
    },
    {
      id: 'f_rating',
      key: 'rating',
      required: false,
      expectedType: 'number',
    },
  ],
};

export const PROJECTS_STANDARD_INPUT: StandardInput = {
  name: '项目笔记',
  enabled: true,
  scope: {
    base: { kind: 'folder', path: 'Projects', includeSubfolders: true },
    conditions: [],
  },
  fields: [
    {
      id: 'f_proj_status',
      key: 'status',
      required: true,
      expectedType: 'text',
      allowedValues: [
        { type: 'text', value: 'todo' },
        { type: 'text', value: 'doing' },
        { type: 'text', value: 'archived' },
      ],
      defaultValue: { type: 'text', value: 'todo' },
    },
  ],
};

export const OVERLAP_STANDARD_INPUT: StandardInput = {
  name: '重叠冲突规范',
  enabled: true,
  scope: {
    base: { kind: 'folder', path: 'Books', includeSubfolders: true },
    conditions: [],
  },
  fields: [
    {
      id: 'f_ov_status',
      key: 'Status',
      required: true,
      expectedType: 'list',
      allowedValues: [{ type: 'text', value: 'in-progress' }],
    },
    {
      id: 'f_ov_author',
      key: 'author',
      required: false,
      expectedType: 'text',
    },
    {
      id: 'f_ov_creator',
      key: 'creator',
      required: false,
      expectedType: 'list',
      legacyKeys: ['作者'],
    },
  ],
};

export async function create015Services() {
  const base = batchServices();
  base.settings.templateFolder = 'Templates';
  load015Fixtures(base.vault);
  const standardsStore = new ObsidianStandardsStore(base.vault);
  const standardsService = new StandardsService(standardsStore, () => base.store.get()?.folders ?? base.vault.getFolders());
  await standardsService.load();
  const scopeService = new ScopeService(() => base.settings);
  const auditService = new AuditService(standardsService, scopeService, base.types, () => base.settings);
  base.snapshot();
  return { ...base, standardsStore, standardsService, scopeService, auditService };
}
