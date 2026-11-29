import { describe, expect, it } from 'vitest';
import { buildAllowedValueRepair, buildFillRepair, buildLegacyKeyRepair, buildTypeConversionRepair } from '../src/domain/audit-fix';
import { BOOKS_STANDARD_INPUT, create015Services } from './support/fixtures015';

describe('0.1.5 issue-to-repair loop, undo & re-audit verification (TC-F01–F06, TC-S01–S02)', () => {
  it('TC-F01, F05, F06: fills default only for selected notes, leaves unselected untouched, and supports undo + re-audit', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const report1 = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });

    // Select only N04 status issue (do not include N05 whitespace status).
    const n04Status = report1.issues.filter(i => i.kind === 'missing-required' && i.fieldKey === 'status' && i.notePath === 'Books/missing-both.md');
    expect(n04Status).toHaveLength(1);
    const n04Author = report1.issues.find(i => i.kind === 'missing-required' && i.fieldKey === 'author' && i.notePath === 'Books/missing-both.md')!;
    expect(n04Author.repairable).toBe(false);

    const n05Before = await svc.vault.readText('Books/empty-and-whitespace.md');
    const plan = buildFillRepair(n04Status, books);
    const view = await svc.planner.createPreview({ scope: plan.scope, operation: plan.operation }, undefined, { paths: plan.paths });
    expect(view.items.map(i => i.path)).toEqual(['Books/missing-both.md']);

    await svc.coordinator.initialize();
    await svc.coordinator.apply(view.id, view.revision);
    expect(svc.vault.frontmatter('Books/missing-both.md').status).toBe('unread');
    expect(await svc.vault.readText('Books/empty-and-whitespace.md')).toBe(n05Before);

    const snap2 = svc.snapshot();
    const report2 = await svc.auditService.runAudit(snap2, { requestId: 2 });
    expect(report2.issues.some(i => i.notePath === 'Books/missing-both.md' && i.fieldKey === 'status')).toBe(false);
    expect(report2.issues.some(i => i.notePath === 'Books/empty-and-whitespace.md' && i.fieldKey === 'status')).toBe(true);

    // Undo restores N04 status back to missing.
    const state = svc.coordinator.getState();
    expect(state.kind).toBe('result');
    if (state.kind === 'result') {
      await svc.restore(state.result.transactionId);
    }
    expect('status' in svc.vault.frontmatter('Books/missing-both.md')).toBe(false);
  });

  it('TC-F02: migrates legacy key and skips destructive target conflict by default', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const report1 = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });

    const legacyIssues = report1.issues.filter(i => i.kind === 'nonstandard-key');
    expect(legacyIssues).toHaveLength(2);
    const plan = buildLegacyKeyRepair(legacyIssues, books);
    const view = await svc.planner.createPreview({ scope: plan.scope, operation: plan.operation }, undefined, { paths: plan.paths });

    const n06Item = view.items.find(i => i.path === 'Books/legacy-clean.md')!;
    const n07Item = view.items.find(i => i.path === 'Books/legacy-conflict.md')!;
    expect(n06Item.disposition).toBe('execute');
    expect(n07Item.conflict).toBe(true);
    expect(n07Item.disposition).toBe('skip');

    await svc.coordinator.initialize();
    await svc.coordinator.apply(view.id, view.revision);

    const report2 = await svc.auditService.runAudit(svc.snapshot(), { requestId: 2 });
    expect(report2.issues.some(i => i.notePath === 'Books/legacy-clean.md')).toBe(false);
    expect(report2.issues.some(i => i.notePath === 'Books/legacy-conflict.md' && i.kind === 'nonstandard-key')).toBe(true);
  });

  it('TC-F03: maps disallowed values explicitly without auto-guessing', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const report1 = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });

    const badStatus = report1.issues.filter(i => i.kind === 'value-not-allowed' && i.fieldKey === 'status');
    expect(badStatus).toHaveLength(1);
    expect(() => buildAllowedValueRepair(badStatus, books, [])).toThrow('audit-no-repair-target');

    const plan = buildAllowedValueRepair(badStatus, books, [
      { from: { type: 'text', value: 'finish' }, to: { type: 'text', value: 'done' } },
    ]);
    const view = await svc.planner.createPreview({ scope: plan.scope, operation: plan.operation }, undefined, { paths: plan.paths });
    await svc.coordinator.initialize();
    await svc.coordinator.apply(view.id, view.revision);

    expect(svc.vault.frontmatter('Books/bad-status.md').status).toBe('done');
    const report2 = await svc.auditService.runAudit(svc.snapshot(), { requestId: 2 });
    expect(report2.issues.some(i => i.notePath === 'Books/bad-status.md')).toBe(false);
  });

  it('TC-F04 & TC-S01: converts valid text numbers, preserves unconvertible values, and blocks stale edits after preview', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const report1 = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });

    const ratingMismatches = report1.issues.filter(i => i.kind === 'type-mismatch' && i.fieldKey === 'rating');
    expect(ratingMismatches).toHaveLength(2);
    expect(() => buildTypeConversionRepair(ratingMismatches, books, { kind: 'wrap-list' })).toThrow('audit-no-repair-target');
    const plan = buildTypeConversionRepair(ratingMismatches, books, { kind: 'text-to-number' });
    const view = await svc.planner.createPreview({ scope: plan.scope, operation: plan.operation }, undefined, { paths: plan.paths });

    // Simulate external edit to N09 after preview generation (TC-S01).
    svc.vault.add('Books/type-mismatch.md', { tags: ['book'], author: '单值作者', status: 'done', rating: '99' });

    await svc.coordinator.initialize();
    await svc.coordinator.apply(view.id, view.revision);

    const state = svc.coordinator.getState();
    expect(state.kind).toBe('result');
    if (state.kind === 'result') {
      expect(state.result.items.find(i => i.path === 'Books/type-mismatch.md')?.status).toBe('stale');
    }
    expect(svc.vault.frontmatter('Books/type-mismatch.md').rating).toBe('99');
    expect(svc.vault.frontmatter('Books/unconvertible-rating.md').rating).toBe('约5分');
  });

  it('accepts only the matching date or datetime target for a date repair', async () => {
    const svc = await create015Services();
    const dates = await svc.standardsService.createStandard({
      ...BOOKS_STANDARD_INPUT,
      fields: [{ id: 'published', key: 'published', expectedType: 'date', required: true }],
    });
    svc.vault.add('Books/dates.md', { tags: ['book'], published: '11/29/2026' });
    const report = await svc.auditService.runAudit(svc.snapshot(), { requestId: 1, restrictPaths: ['Books/dates.md'] });
    const conversion = { kind: 'normalize-date', target: 'date', regionFormat: 'MDY' } as const;

    expect(report.issues).toHaveLength(1);
    expect(() => buildTypeConversionRepair(report.issues, dates, { ...conversion, target: 'datetime' })).toThrow('audit-no-repair-target');
    expect(buildTypeConversionRepair(report.issues, dates, conversion).operation).toMatchObject({ conversion });
  });
});
