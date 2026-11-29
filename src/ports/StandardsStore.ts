import type { LoadedStandardsDocument, StandardsDocumentV1 } from '../domain/standard';

export type LoadedStandards = LoadedStandardsDocument;

export interface StandardsStore {
  load(): Promise<LoadedStandards>;
  save(document: StandardsDocumentV1): Promise<void>;
}
