import { OperationError } from '../domain/errors';
import {
  exceptionMatchKey,
  STANDARDS_SCHEMA_VERSION,
  validateException,
  validateStandard,
  type AuditException,
  type MetadataStandard,
  type StandardsDocumentV1,
} from '../domain/standard';
import type { StandardsStore } from '../ports/StandardsStore';

export type StandardInput = Omit<MetadataStandard, 'id' | 'createdAt' | 'updatedAt'>;
export type ExceptionInput = Omit<AuditException, 'id' | 'createdAt'>;

export interface StandardsState {
  status: 'loading' | 'ready' | 'corrupted' | 'stale';
  revision: number;
  standards: readonly MetadataStandard[];
  exceptions: readonly AuditException[];
  errorCode?: 'standards-corrupted' | 'standards-unsupported' | 'standards-stale';
}

function nextId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export class StandardsService {
  private state: StandardsState = {
    status: 'loading',
    revision: 0,
    standards: [],
    exceptions: [],
  };
  private readonly listeners = new Set<() => void>();
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: StandardsStore,
    private readonly getFolders: () => readonly string[] = () => [],
  ) {}

  getState(): StandardsState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch { /* View listeners must not disrupt storage updates. */ }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async load(): Promise<void> {
    return this.enqueue(async () => {
      try {
        const loaded = await this.store.load();
        if (loaded.kind === 'empty') {
          this.state = {
            status: 'ready',
            revision: this.state.revision + 1,
            standards: [],
            exceptions: [],
          };
        } else if (loaded.kind === 'corrupted') {
          this.state = {
            status: 'corrupted',
            revision: this.state.revision + 1,
            standards: [],
            exceptions: [],
            errorCode: loaded.issue,
          };
        } else {
          this.state = {
            status: 'ready',
            revision: this.state.revision + 1,
            standards: loaded.document.standards,
            exceptions: loaded.document.exceptions,
          };
        }
      } catch {
        this.state = {
          status: 'corrupted',
          revision: this.state.revision + 1,
          standards: [],
          exceptions: [],
          errorCode: 'standards-corrupted',
        };
      }
      this.emit();
    });
  }

  async reload(): Promise<void> {
    await this.load();
  }

  private ensureReady(): void {
    if (this.state.status !== 'ready') {
      throw new OperationError(this.state.errorCode ?? 'standards-corrupted');
    }
  }

  private async persist(standards: MetadataStandard[], exceptions: AuditException[]): Promise<void> {
    const document: StandardsDocumentV1 = {
      schemaVersion: STANDARDS_SCHEMA_VERSION,
      standards,
      exceptions,
    };
    try {
      await this.store.save(document);
    } catch (error) {
      if (error instanceof OperationError && error.code === 'standards-stale') {
        this.state = { ...this.state, status: 'stale', revision: this.state.revision + 1, errorCode: error.code };
        this.emit();
      }
      throw error;
    }
    this.state = {
      status: 'ready',
      revision: this.state.revision + 1,
      standards,
      exceptions,
    };
    this.emit();
  }

  async createStandard(input: StandardInput): Promise<MetadataStandard> {
    return this.enqueue(async () => {
      this.ensureReady();
      const now = Date.now();
      const candidate = validateStandard({
        ...structuredClone(input),
        id: nextId('std'),
        createdAt: now,
        updatedAt: now,
      }, this.getFolders(), { strictFolders: true });
      const nextStandards = [...this.state.standards, candidate];
      await this.persist(nextStandards, [...this.state.exceptions]);
      return candidate;
    });
  }

  async updateStandard(id: string, patch: StandardInput): Promise<MetadataStandard> {
    return this.enqueue(async () => {
      this.ensureReady();
      const existing = this.state.standards.find(item => item.id === id);
      if (!existing) throw new OperationError('standard-not-found');
      const updated = validateStandard({
        ...structuredClone(patch),
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: Date.now(),
      }, this.getFolders(), { strictFolders: true });
      const nextStandards = this.state.standards.map(item => item.id === id ? updated : item);
      await this.persist(nextStandards, [...this.state.exceptions]);
      return updated;
    });
  }

  async duplicateStandard(id: string): Promise<MetadataStandard> {
    return this.enqueue(async () => {
      this.ensureReady();
      const existing = this.state.standards.find(item => item.id === id);
      if (!existing) throw new OperationError('standard-not-found');
      const now = Date.now();
      const copy = validateStandard({
        ...structuredClone(existing),
        id: nextId('std'),
        name: `${existing.name} (Copy)`,
        createdAt: now,
        updatedAt: now,
      }, this.getFolders(), { strictFolders: false });
      const nextStandards = [...this.state.standards, copy];
      await this.persist(nextStandards, [...this.state.exceptions]);
      return copy;
    });
  }

  async setStandardEnabled(id: string, enabled: boolean): Promise<MetadataStandard> {
    return this.enqueue(async () => {
      this.ensureReady();
      const existing = this.state.standards.find(item => item.id === id);
      if (!existing) throw new OperationError('standard-not-found');
      const updated: MetadataStandard = {
        ...structuredClone(existing),
        enabled,
        updatedAt: Date.now(),
      };
      const nextStandards = this.state.standards.map(item => item.id === id ? updated : item);
      await this.persist(nextStandards, [...this.state.exceptions]);
      return updated;
    });
  }

  async deleteStandard(id: string): Promise<void> {
    return this.enqueue(async () => {
      this.ensureReady();
      if (!this.state.standards.some(item => item.id === id)) throw new OperationError('standard-not-found');
      const nextStandards = this.state.standards.filter(item => item.id !== id);
      const nextExceptions = this.state.exceptions.filter(item => item.standardId !== id);
      await this.persist(nextStandards, nextExceptions);
    });
  }

  async addException(input: ExceptionInput): Promise<AuditException> {
    return this.enqueue(async () => {
      this.ensureReady();
      if (!this.state.standards.some(item => item.id === input.standardId)) {
        throw new OperationError('standard-not-found');
      }
      const candidate = validateException({
        ...structuredClone(input),
        id: nextId('exc'),
        createdAt: Date.now(),
      });
      const key = exceptionMatchKey(candidate);
      const existing = this.state.exceptions.find(item => exceptionMatchKey(item) === key);
      if (existing) {
        if (candidate.reason && candidate.reason !== existing.reason) {
          const updated: AuditException = { ...existing, reason: candidate.reason };
          const nextExceptions = this.state.exceptions.map(item => item.id === existing.id ? updated : item);
          await this.persist([...this.state.standards], nextExceptions);
          return updated;
        }
        return existing;
      }
      const nextExceptions = [...this.state.exceptions, candidate];
      await this.persist([...this.state.standards], nextExceptions);
      return candidate;
    });
  }

  async removeException(id: string): Promise<void> {
    return this.enqueue(async () => {
      this.ensureReady();
      const nextExceptions = this.state.exceptions.filter(item => item.id !== id);
      if (nextExceptions.length === this.state.exceptions.length) return;
      await this.persist([...this.state.standards], nextExceptions);
    });
  }

  async pruneMissingPathExceptions(existingPaths: ReadonlySet<string>): Promise<number> {
    return this.enqueue(async () => {
      this.ensureReady();
      const nextExceptions = this.state.exceptions.filter(item => existingPaths.has(item.notePath));
      const removed = this.state.exceptions.length - nextExceptions.length;
      if (removed === 0) return 0;
      await this.persist([...this.state.standards], nextExceptions);
      return removed;
    });
  }
}
