import { describe, expect, it } from 'vitest';
import {
  BOOKS_STANDARD_INPUT,
  OVERLAP_STANDARD_INPUT,
  PROJECTS_STANDARD_INPUT,
  create015Services,
} from './support/fixtures015';

describe('0.1.5 draft generation, audit evaluation & exceptions (TC-M02, M05, M06, TC-A01–A09, TC-P01–P03)', () => {
  it('TC-M05: generates draft without locking majority values or auto-filling defaults', async () => {
    const svc = await create015Services();
    const draft = await svc.auditService.generateDraft(svc.store.get()!, BOOKS_STANDARD_INPUT.scope, { requestId: 1 });

    expect(draft.checkableCount).toBe(10);
    expect(draft.uncheckableCount).toBe(1);
    const statusField = draft.fields.find(f => f.key === 'status')!;
    expect(statusField.presentCount).toBe(9);
    expect(statusField.suggestedType).toBe('text');
    expect(statusField.selected).toBe(false);
    expect(statusField.samples.some(s => s.scalar.type === 'text' && s.scalar.value === 'done')).toBe(true);
  });

  it('infers the suggested type from the nonempty population while retaining actual type counts', async () => {
    const svc = await create015Services();
    svc.vault.add('Draft/empty.md', { score: '' });
    svc.vault.add('Draft/whitespace.md', { score: '   ' });
    svc.vault.add('Draft/empty-list.md', { score: [] });
    svc.vault.add('Draft/number.md', { score: 8, constructor: 'valid field' });
    const draft = await svc.auditService.generateDraft(svc.snapshot(), {
      base: { kind: 'folder', path: 'Draft', includeSubfolders: false }, conditions: [],
    }, { requestId: 1 });

    expect(draft.fields.find(field => field.key === 'score')).toMatchObject({
      presentCount: 4, nonEmptyCount: 1, suggestedType: 'number',
      actualTypeCounts: { text: 2, list: 1, number: 1 },
    });
    expect(draft.fields.find(field => field.key === 'constructor')?.samples).toHaveLength(1);
  });

  it('TC-M06: reports read-only declaration conflict warning without modifying types.json', async () => {
    const svc = await create015Services();
    const conflictTypes = JSON.stringify({ types: { author: 'text', status: 'text', rating: 'number' } });
    svc.vault.config.set('types.json', conflictTypes);
    await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);

    const report = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });
    expect(report.declarationWarnings).toHaveLength(1);
    expect(report.declarationWarnings[0]).toMatchObject({
      fieldKey: 'author',
      expectedType: 'list',
      declaredType: 'text',
    });
    expect(svc.vault.config.get('types.json')).toBe(conflictTypes);
  });

  it('TC-M02, TC-A01–A04, TC-A08: audits scope accurately, distinguishes empty/whitespace/0, and isolates uncheckable notes', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    await svc.standardsService.createStandard(PROJECTS_STANDARD_INPUT);

    // Add an optional whitespace rating case to verify dirty whitespace on optional field is caught.
    svc.vault.add('Books/opt-whitespace.md', { tags: ['book'], author: ['鲁迅'], status: 'done', rating: '   ' });
    // Add a list-field value-not-allowed case.
    const listStd = await svc.standardsService.createStandard({
      name: '标签列表测试',
      enabled: true,
      scope: { base: { kind: 'folder', path: 'Books', includeSubfolders: true }, conditions: [] },
      fields: [{
        id: 'f_tags_list',
        key: 'genre',
        required: false,
        expectedType: 'list',
        allowedValues: [{ type: 'text', value: 'fiction' }],
      }],
    });
    svc.vault.add('Books/clean.md', { tags: ['book'], author: ['鲁迅'], status: 'done', rating: 5, genre: ['fiction', 'essay', { nested: true }] });
    svc.vault.setText('Books/tags-incomplete.md', '---\ntags: [book]\nauthor: [A]\nstatus: done\n---\n');
    svc.vault.unavailableTags.add('Books/tags-incomplete.md');
    const snap = svc.snapshot();

    const report = await svc.auditService.runAudit(snap, { requestId: 1, standardIds: [books.id] });
    // N01..N11 (11) + opt-whitespace + tags-incomplete = 13 matched; N12 (#book missing), N13 (Projects), N14 (Templates) excluded.
    expect(report.matchedNoteCount).toBe(13);
    // Clean notes: N01, N02, N03 (rating: 0 is valid!) => 3 passed.
    expect(report.passedNoteCount).toBe(3);
    // Uncheckable: N11 (frontmatter-invalid) and tags-incomplete (tags-incomplete).
    expect(report.uncheckable.map(u => [u.notePath, u.reason])).toEqual([
      ['Books/broken-yaml.md', 'frontmatter-invalid'],
      ['Books/tags-incomplete.md', 'tags-incomplete'],
    ]);

    const n05Issues = report.issues.filter(i => i.notePath === 'Books/empty-and-whitespace.md');
    expect(n05Issues.find(i => i.fieldKey === 'author')?.fieldState).toBe('empty-list');
    expect(n05Issues.find(i => i.fieldKey === 'status')?.fieldState).toBe('whitespace');

    const optWsIssue = report.issues.find(i => i.notePath === 'Books/opt-whitespace.md' && i.fieldKey === 'rating');
    expect(optWsIssue?.kind).toBe('type-mismatch');

    const n09Rating = report.issues.find(i => i.notePath === 'Books/type-mismatch.md' && i.fieldKey === 'rating');
    expect(n09Rating?.kind).toBe('type-mismatch');

    const n08Status = report.issues.find(i => i.notePath === 'Books/bad-status.md' && i.fieldKey === 'status');
    expect(n08Status?.kind).toBe('value-not-allowed');
    expect(n08Status?.disallowedValues).toEqual(['finish']);

    // Keep unsupported members available for diagnostics even when the issue requires manual editing.
    const listReport = await svc.auditService.runAudit(snap, { requestId: 2, standardIds: [listStd.id] });
    const genreIssue = listReport.issues.find(i => i.notePath === 'Books/clean.md' && i.fieldKey === 'genre');
    expect(genreIssue).toMatchObject({
      kind: 'value-not-allowed',
      disallowedValues: ['essay', { nested: true }],
      allowedValues: [{ type: 'text', value: 'fiction' }],
      repairable: false,
    });

    // Projects/app.md passes under PROJECTS_STANDARD_INPUT without Books conflict.
    const allReport = await svc.auditService.runAudit(snap, { requestId: 3 });
    expect(allReport.issues.some(i => i.notePath === 'Projects/app.md')).toBe(false);
  });

  it('TC-A05: detects overlapping standard conflicts and blocks repairs on conflicting fields', async () => {
    const svc = await create015Services();
    await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    await svc.standardsService.createStandard(OVERLAP_STANDARD_INPUT);

    const report = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });
    const cleanConflicts = report.conflicts.filter(c => c.notePath === 'Books/clean.md');
    expect(cleanConflicts.some(c => c.reasons.includes('key-casing-conflict') && c.reasons.includes('expected-type-conflict'))).toBe(true);
    expect(cleanConflicts.some(c => c.reasons.includes('legacy-target-conflict'))).toBe(true);
    expect(report.issues.some(i => i.notePath === 'Books/clean.md' && (i.fieldKey === 'status' || i.fieldKey === 'author'))).toBe(false);
  });

  it('checks all enabled overlaps for conflicts when auditing a single standard', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const overlap = await svc.standardsService.createStandard(OVERLAP_STANDARD_INPUT);
    const options = { requestId: 1, standardIds: [books.id], restrictPaths: ['Books/missing-both.md', 'Books/legacy-clean.md', 'Books/no-tag.md'] };
    const report = await svc.auditService.runAudit(svc.store.get()!, options);

    expect(report.auditedStandardIds).toEqual([books.id]);
    expect(report.matchedNoteCount).toBe(2);
    expect(report.matchedNoteCounts.get(books.id)).toBe(2);
    expect(report.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ fieldKey: 'status', standardIds: [books.id, overlap.id] }),
      expect.objectContaining({ fieldKey: '作者', reasons: ['legacy-target-conflict'] }),
    ]));
    expect(report.issues.some(issue => issue.fieldKey === 'status' || issue.fieldKey === 'author')).toBe(false);

    await svc.standardsService.setStandardEnabled(overlap.id, false);
    const noOverlap = await svc.auditService.runAudit(svc.store.get()!, options);
    expect(noOverlap.conflicts).toHaveLength(0);
    expect(noOverlap.issues.some(issue => issue.fieldKey === 'status' && issue.repairable)).toBe(true);
  });

  it('keeps issue selection identities distinct when filenames and field keys contain separators', async () => {
    const svc = await create015Services();
    const standard = await svc.standardsService.createStandard({
      ...BOOKS_STANDARD_INPUT,
      scope: { base: { kind: 'all' }, conditions: [] },
      fields: ['B.md_rate', 'rate'].map(key => ({
        id: key, key, required: true, expectedType: 'text', defaultValue: { type: 'text', value: 'added' },
      })),
    });
    const paths = ['Books/A.md', 'Books/A.md_B.md'];
    for (const path of paths) svc.vault.add(path);
    const report = await svc.auditService.runAudit(svc.snapshot(), {
      requestId: 1, standardIds: [standard.id], restrictPaths: paths,
    });

    expect(report.issues).toHaveLength(4);
    expect(new Set(report.issues.map(issue => issue.id)).size).toBe(4);
  });

  it('TC-A06 & TC-A07: scopes exceptions precisely to note+field+kind and supports revocation & missing-file pruning', async () => {
    const svc = await create015Services();
    const books = await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);

    const exc = await svc.standardsService.addException({
      standardId: books.id,
      notePath: 'Books/missing-both.md',
      fieldKey: 'author',
      issueKind: 'missing-required',
      reason: '合集无单一作者',
    });

    const report1 = await svc.auditService.runAudit(svc.store.get()!, { requestId: 1 });
    expect(report1.issues.some(i => i.notePath === 'Books/missing-both.md' && i.fieldKey === 'author')).toBe(false);
    expect(report1.issues.some(i => i.notePath === 'Books/missing-both.md' && i.fieldKey === 'status')).toBe(true);
    expect(report1.issues.some(i => i.notePath === 'Books/empty-and-whitespace.md' && i.fieldKey === 'author')).toBe(true);
    expect(report1.suppressedIssues).toHaveLength(1);

    // Delete file and verify audit doesn't crash and prune removes stale exception.
    svc.vault.files.delete('Books/missing-both.md');
    const snap2 = svc.snapshot();
    const report2 = await svc.auditService.runAudit(snap2, { requestId: 2 });
    expect(report2.matchedNoteCount).toBe(10);

    const pruned = await svc.standardsService.pruneMissingPathExceptions(new Set(snap2.files.keys()));
    expect(pruned).toBe(1);
    expect(svc.standardsService.getState().exceptions).toHaveLength(0);

    // Revoke check when note exists.
    svc.vault.add('Books/missing-both.md', { tags: ['book'] });
    const snap3 = svc.snapshot();
    const exc2 = await svc.standardsService.addException({
      standardId: books.id,
      notePath: 'Books/missing-both.md',
      fieldKey: 'author',
      issueKind: 'missing-required',
    });
    expect(exc2.id).not.toBe(exc.id);
    await svc.standardsService.removeException(exc2.id);
    const report3 = await svc.auditService.runAudit(snap3, { requestId: 3 });
    expect(report3.issues.some(i => i.notePath === 'Books/missing-both.md' && i.fieldKey === 'author')).toBe(true);
  });

  it('handles missing folder scope warning gracefully without aborting other standards', async () => {
    const svc = await create015Services();
    await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    await svc.standardsService.createStandard(PROJECTS_STANDARD_INPUT);
    // Remove all Projects/ files so Projects folder disappears from snapshot.
    svc.vault.files.delete('Projects/app.md');
    svc.vault.folders.delete('Projects');
    const snap = svc.snapshot();

    const report = await svc.auditService.runAudit(snap, { requestId: 1 });
    expect(report.scopeWarnings).toHaveLength(1);
    expect(report.scopeWarnings[0].folderPath).toBe('Projects');
    expect(report.matchedNoteCount).toBe(11);
  });

  it('TC-A09 & TC-P01–P03: audits 10,000-note synthetic vault and honors AbortSignal cancellation', async () => {
    const svc = await create015Services();
    for (let i = 0; i < 10000; i++) {
      svc.vault.add(`Books/bulk-${i}.md`, {
        tags: ['book'],
        author: ['Author'],
        status: i % 10 === 0 ? 'invalid' : 'done',
      });
    }
    await svc.standardsService.createStandard(BOOKS_STANDARD_INPUT);
    const snap = svc.snapshot();

    const abort = new AbortController();
    abort.abort();
    await expect(svc.auditService.runAudit(snap, { requestId: 1, signal: abort.signal })).rejects.toThrow();

    const start = performance.now();
    const report = await svc.auditService.runAudit(snap, { requestId: 2 });
    const elapsed = performance.now() - start;

    expect(report.matchedNoteCount).toBeGreaterThan(10000);
    expect(elapsed).toBeLessThan(5000);
  });
});
