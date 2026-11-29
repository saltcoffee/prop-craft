import { describe, expect, it, vi } from 'vitest';
import { decodeStandardsDocument, validateStandard } from '../src/domain/standard';
import { ObsidianStandardsStore, STANDARDS_PATH } from '../src/infrastructure/ObsidianStandardsStore';
import { StandardsService } from '../src/application/StandardsService';
import { BOOKS_STANDARD_INPUT, create015Services } from './support/fixtures015';

describe('0.1.5 metadata standards model, validation & persistence (TC-M01–TC-M04, TC-M07)', () => {
  it('TC-M01 & TC-M07: supports full CRUD, persistence across reload, and zero note writes', async () => {
    const svc = await create015Services();
    const beforeWrites = svc.vault.noteWrites;

    const created = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    expect(created.name).toBe('阅读笔记');
    expect(svc.vault.config.has(STANDARDS_PATH)).toBe(true);

    const duplicated = await svc.standardsService.duplicateStandard(created.id);
    expect(duplicated.id).not.toBe(created.id);

    await svc.standardsService.setStandardEnabled(duplicated.id, false);
    await svc.standardsService.updateStandard(created.id, { ...BOOKS_STANDARD_INPUT, description: '已更新' });

    // Reload into a fresh StandardsService instance to verify restart persistence.
    const reloaded = new StandardsService(new ObsidianStandardsStore(svc.vault), () => svc.vault.getFolders());
    await reloaded.load();
    expect(reloaded.getState().status).toBe('ready');
    expect(reloaded.getState().standards).toHaveLength(2);
    expect(reloaded.getState().standards.find(s => s.id === created.id)?.description).toBe('已更新');
    expect(reloaded.getState().standards.find(s => s.id === duplicated.id)?.enabled).toBe(false);

    // Deleting a standard cascades to its exceptions.
    await reloaded.addException({
      standardId: created.id,
      notePath: 'Books/missing-both.md',
      fieldKey: 'author',
      issueKind: 'missing-required',
    });
    expect(reloaded.getState().exceptions).toHaveLength(1);
    await reloaded.deleteStandard(created.id);
    expect(reloaded.getState().exceptions).toHaveLength(0);

    // Zero writes to vault notes throughout standard lifecycle.
    expect(svc.vault.noteWrites).toBe(beforeWrites);
  });

  it('TC-M03: rejects reserved keys, case-insensitive duplicates, and colliding legacy keys', () => {
    const folders = ['Books'];
    const base = { ...BOOKS_STANDARD_INPUT, id: 'std_1', createdAt: 1, updatedAt: 1 };

    expect(() => validateStandard({
      ...base,
      fields: [{ id: 'f1', key: 'tags', required: true, expectedType: 'list' }],
    }, folders)).toThrow('standard-invalid');

    expect(() => validateStandard({
      ...base,
      fields: [
        { id: 'f1', key: 'Status', required: true, expectedType: 'text' },
        { id: 'f2', key: 'status', required: false, expectedType: 'text' },
      ],
    }, folders)).toThrow('standard-duplicate-key');

    expect(() => validateStandard({
      ...base,
      fields: [{ id: 'f1', key: 'author', required: true, expectedType: 'list', legacyKeys: ['Author'] }],
    }, folders)).toThrow('standard-duplicate-key');

    expect(() => validateStandard({
      ...base,
      fields: [
        { id: 'f1', key: 'author', required: true, expectedType: 'list', legacyKeys: ['writer'] },
        { id: 'f2', key: 'writer', required: false, expectedType: 'text' },
      ],
    }, folders)).toThrow('standard-duplicate-key');
  });

  it('TC-M04: rejects incompatible defaults, unsafe numeric targets, and out-of-allowed defaults', () => {
    const folders = ['Books'];
    const base = { ...BOOKS_STANDARD_INPUT, id: 'std_1', createdAt: 1, updatedAt: 1 };

    expect(() => validateStandard({
      ...base,
      fields: [{
        id: 'f1',
        key: 'rating',
        required: true,
        expectedType: 'number',
        defaultValue: { type: 'text', value: '5' },
      }],
    }, folders)).toThrow('standard-default-invalid');

    expect(() => validateStandard({
      ...base,
      fields: [{
        id: 'f1',
        key: 'status',
        required: true,
        expectedType: 'text',
        allowedValues: [{ type: 'text', value: 'unread' }],
        defaultValue: { type: 'text', value: 'done' },
      }],
    }, folders)).toThrow('standard-default-invalid');

    expect(() => validateStandard({
      ...base,
      fields: [{
        id: 'f1',
        key: 'rating',
        required: true,
        expectedType: 'number',
        defaultValue: { type: 'number', value: Number.MAX_SAFE_INTEGER + 2 },
      }],
    }, folders)).toThrow('standard-default-invalid');
  });

  it('TC-M07 (corrupted storage): preserves damaged standards.json and refuses mutations', async () => {
    const svc = await create015Services();
    const brokenRaw = '{not valid json';
    svc.vault.config.set(STANDARDS_PATH, brokenRaw);
    await svc.standardsService.reload();

    expect(svc.standardsService.getState().status).toBe('corrupted');
    expect(svc.standardsService.getState().errorCode).toBe('standards-corrupted');
    await expect(svc.standardsService.createStandard(BOOKS_STANDARD_INPUT)).rejects.toThrow('standards-corrupted');
    expect(svc.vault.config.get(STANDARDS_PATH)).toBe(brokenRaw);

    const future = decodeStandardsDocument(JSON.stringify({ schemaVersion: 99, standards: [], exceptions: [] }));
    expect(future).toEqual({ kind: 'corrupted', issue: 'standards-unsupported' });
  });

  it.each([
    ['invalid JSON', '{not valid json'],
    ['a newer version', '{"schemaVersion":2,"standards":[],"exceptions":[]}'],
  ])('preserves %s introduced after loading', async (_description, external) => {
    const svc = await create015Services();
    const standard = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    svc.vault.config.set(STANDARDS_PATH, external);

    await expect(svc.standardsService.setStandardEnabled(standard.id, false)).rejects.toThrow('standards-stale');
    expect(svc.standardsService.getState()).toMatchObject({ status: 'stale', standards: [standard] });
    expect(svc.vault.config.get(STANDARDS_PATH)).toBe(external);
    await svc.standardsService.reload();
    expect(svc.standardsService.getState().status).toBe('corrupted');
  });

  it('checks the original content inside the atomic update and resumes after reload', async () => {
    const svc = await create015Services();
    const original = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const external = JSON.stringify({ schemaVersion: 1, standards: [{ ...original, name: 'Updated elsewhere' }], exceptions: [] });
    const process = svc.vault.processConfigFile.bind(svc.vault);
    vi.spyOn(svc.vault, 'processConfigFile').mockImplementationOnce((path, transform) => {
      svc.vault.config.set(path, external);
      return process(path, transform);
    });

    await expect(svc.standardsService.setStandardEnabled(original.id, false)).rejects.toThrow('standards-stale');
    expect(svc.vault.config.get(STANDARDS_PATH)).toBe(external);
    await svc.standardsService.reload();
    const updated = await svc.standardsService.setStandardEnabled(original.id, false);
    expect(updated).toMatchObject({ name: 'Updated elsewhere', enabled: false });
  });

  it('rejects the first save when the previously missing file now exists', async () => {
    const svc = await create015Services();
    const external = '{"schemaVersion":1,"standards":[],"exceptions":[]}';
    svc.vault.config.set(STANDARDS_PATH, external);

    await expect(svc.standardsService.createStandard(BOOKS_STANDARD_INPUT)).rejects.toThrow('standards-stale');
    expect(svc.vault.config.get(STANDARDS_PATH)).toBe(external);
  });

  it('persists exact signed zero values across reload', async () => {
    const svc = await create015Services();
    const standard = await svc.standardsService.createStandard({
      ...BOOKS_STANDARD_INPUT,
      fields: [{
        id: 'score',
        key: 'score',
        expectedType: 'number',
        required: true,
        allowedValues: [{ type: 'number', value: -0 }, { type: 'number', value: 0 }],
        defaultValue: { type: 'number', value: -0 },
      }],
    });

    await svc.standardsService.reload();
    expect(svc.standardsService.getState()).toMatchObject({ status: 'ready', standards: [standard] });
    const [rule] = svc.standardsService.getState().standards[0].fields;
    expect(rule.allowedValues?.map(item => item.value)).toEqual([-0, 0]);
    expect(rule.defaultValue?.value).toBe(-0);
  });
});
