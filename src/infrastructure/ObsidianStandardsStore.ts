import { OperationError } from '../domain/errors';
import { decodeStandardsDocument, encodeStandardsDocument, type StandardsDocumentV1 } from '../domain/standard';
import type { LoadedStandards, StandardsStore } from '../ports/StandardsStore';
import type { VaultPort } from '../ports/VaultPort';

export const STANDARDS_PATH = 'plugins/propcraft/standards.json';

export class ObsidianStandardsStore implements StandardsStore {
  private baseline: string | null | undefined;

  constructor(private readonly vault: VaultPort) {}

  async load(): Promise<LoadedStandards> {
    this.baseline = undefined;
    const raw = await this.vault.readConfigFile(STANDARDS_PATH);
    const loaded = decodeStandardsDocument(raw);
    if (loaded.kind !== 'corrupted') this.baseline = raw;
    return loaded;
  }

  async save(document: StandardsDocumentV1): Promise<void> {
    const baseline = this.baseline;
    if (baseline === undefined) throw new OperationError('standards-stale', STANDARDS_PATH);
    const serialized = encodeStandardsDocument(document);
    const current = await this.vault.readConfigFile(STANDARDS_PATH);
    if (current !== baseline) throw new OperationError('standards-stale', STANDARDS_PATH);
    if (baseline === null) {
      await this.vault.writeConfigFile(STANDARDS_PATH, serialized);
      if (await this.vault.readConfigFile(STANDARDS_PATH) !== serialized) throw new OperationError('write-failed', STANDARDS_PATH);
    } else {
      const saved = await this.vault.processConfigFile(STANDARDS_PATH, raw => {
        if (raw !== baseline) throw new OperationError('standards-stale', STANDARDS_PATH);
        return serialized;
      });
      if (saved !== serialized) throw new OperationError('write-failed', STANDARDS_PATH);
    }
    this.baseline = serialized;
  }
}
