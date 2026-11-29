import {
  buildDeclarationConflictMap,
  collectDeclarationWarnings,
  createAuditAccumulator,
  type AuditReport,
  type ScopeWarning,
  type UncheckableReason,
} from '../domain/audit';
import type { FileMeta, VaultSnapshot } from '../domain/models';
import { matchScope } from '../domain/scope';
import { standardToScopeQuery, type StandardScope } from '../domain/standard';
import { buildStandardDraft, type StandardDraft } from '../domain/standard-draft';
import type { PropCraftSettings } from '../settings-model';
import { exclusionFingerprint } from './exclude';
import type { ScopeService } from './ScopeService';
import type { StandardsService } from './StandardsService';
import type { TypeMigration } from './TypeMigration';

export interface AuditOptions {
  requestId: number;
  signal?: AbortSignal;
  standardIds?: readonly string[];
  restrictPaths?: readonly string[];
  onProgress?: (processed: number, total: number) => void;
}

const AUDIT_BATCH_SIZE = 250;

function yieldMainThread(): Promise<void> {
  return new Promise(resolve => { window.setTimeout(resolve, 0); });
}

function classifyUncheckable(
  file: FileMeta | undefined,
  scopeReason: 'frontmatter-invalid' | 'metadata-stale' | undefined,
  hasTagCondition: boolean,
): UncheckableReason {
  if (scopeReason === 'frontmatter-invalid' || file?.frontmatterParseError) return 'frontmatter-invalid';
  if (hasTagCondition && file?.tagsComplete === false) return 'tags-incomplete';
  return 'metadata-stale';
}

export class AuditService {
  constructor(
    private readonly standardsService: StandardsService,
    private readonly scopeService: ScopeService,
    private readonly typeMigration: TypeMigration,
    private readonly getSettings: () => PropCraftSettings,
  ) {}

  async generateDraft(
    snapshot: VaultSnapshot,
    scope: StandardScope,
    options: { requestId: number; signal?: AbortSignal },
  ): Promise<StandardDraft> {
    options.signal?.throwIfAborted();
    const scopeResult = await this.scopeService.evaluate(standardToScopeQuery(scope), snapshot, {
      requestId: options.requestId,
      signal: options.signal,
    });
    options.signal?.throwIfAborted();
    const declarations = await this.typeMigration.loadDeclarations();
    options.signal?.throwIfAborted();
    const files: FileMeta[] = scopeResult.effectivePaths.flatMap(path => {
      const file = snapshot.files.get(path);
      return file ? [file] : [];
    });
    return buildStandardDraft({
      requestId: options.requestId,
      snapshotRevision: snapshot.revision,
      settingsFingerprint: exclusionFingerprint(this.getSettings()),
      scope,
      files,
      uncheckableCount: scopeResult.unknownPaths.length,
      declarations,
    });
  }

  async runAudit(snapshot: VaultSnapshot, options: AuditOptions): Promise<AuditReport> {
    options.signal?.throwIfAborted();
    const standardsState = this.standardsService.getState();
    const settingsFingerprint = exclusionFingerprint(this.getSettings());
    const targetSet = options.standardIds ? new Set(options.standardIds) : null;
    const standards = standardsState.standards.filter(standard =>
      targetSet ? targetSet.has(standard.id) : standard.enabled,
    );
    const folders = new Set(snapshot.folders);
    const overlapScopes = targetSet ? standardsState.standards
      .filter(standard => standard.enabled && !targetSet.has(standard.id)
        && (standard.scope.base.kind === 'all' || folders.has(standard.scope.base.path)))
      .map(standard => ({ standard, scope: standardToScopeQuery(standard.scope) })) : [];

    const declarations = await this.typeMigration.loadDeclarations();
    options.signal?.throwIfAborted();

    const declarationWarnings = collectDeclarationWarnings(standards, declarations);
    const declarationConflictMap = buildDeclarationConflictMap(declarationWarnings);
    const acc = createAuditAccumulator(standardsState.exceptions, declarationConflictMap);
    const restrictSet = options.restrictPaths ? new Set(options.restrictPaths) : null;
    const scopeWarnings: ScopeWarning[] = [];

    for (const standard of standards) {
      options.signal?.throwIfAborted();
      if (standard.scope.base.kind === 'folder' && !folders.has(standard.scope.base.path)) {
        scopeWarnings.push({
          standardId: standard.id,
          standardName: standard.name,
          reason: 'folder-missing',
          folderPath: standard.scope.base.path,
        });
        continue;
      }

      const scopeResult = await this.scopeService.evaluate(standardToScopeQuery(standard.scope), snapshot, {
        requestId: options.requestId,
        signal: options.signal,
      });
      const hasTagCondition = standard.scope.conditions.some(condition => condition.kind === 'tag');

      for (const path of scopeResult.unknownPaths) {
        if (restrictSet && !restrictSet.has(path)) continue;
        acc.addUncheckable(path, standard.id, classifyUncheckable(snapshot.files.get(path), scopeResult.reasons[path], hasTagCondition));
      }

      for (const path of scopeResult.effectivePaths) {
        if (restrictSet && !restrictSet.has(path)) continue;
        const file = snapshot.files.get(path);
        if (!file || file.metadataStatus === 'unavailable' || file.frontmatterParseError || (hasTagCondition && file.tagsComplete === false)) {
          acc.addUncheckable(path, standard.id, classifyUncheckable(file, undefined, hasTagCondition));
          continue;
        }
        acc.addMatched(path, standard);
      }
    }

    const noteEntries = acc.getMatchedEntries();
    const total = noteEntries.length;
    for (let index = 0; index < total; index++) {
      if (index > 0 && index % AUDIT_BATCH_SIZE === 0) {
        options.onProgress?.(index, total);
        await yieldMainThread();
        options.signal?.throwIfAborted();
      }
      const [path, noteStandards] = noteEntries[index];
      const file = snapshot.files.get(path);
      if (file) {
        const overlapping = overlapScopes.flatMap(({ standard, scope }) => matchScope(file, scope) === 'match' ? [standard] : []);
        acc.processNote(path, file, noteStandards, overlapping);
      }
    }
    options.onProgress?.(total, total);

    return acc.finalize({
      requestId: options.requestId,
      snapshotRevision: snapshot.revision,
      settingsFingerprint,
      standardsRevision: standardsState.revision,
      auditedStandardIds: standards.map(standard => standard.id),
      declarationWarnings,
      scopeWarnings,
    });
  }
}
