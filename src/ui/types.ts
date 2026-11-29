import type { IndexStatus } from '../application/SnapshotStore';
import type { ChangeOperation, VaultSnapshot } from '../domain/models';
import type { ScopeQuery, ScopeResult } from '../domain/scope';
import type { Translate } from '../i18n';
import type PropCraftPlugin from '../main';

export type TabKey = 'overview' | 'properties' | 'tags' | 'bulk' | 'standards' | 'history';

export interface AuditTarget {
  standardIds?: readonly string[];
}

export interface PageProps {
  plugin: PropCraftPlugin;
  snapshot: VaultSnapshot | null;
  sourceSnapshot?: VaultSnapshot | null;
  scope: ScopeResult | null;
  canPreview: boolean;
  t: Translate;
  requestPreview: (operation: ChangeOperation) => Promise<void>;
  requestScopedPreview?: (operation: ChangeOperation, scope: ScopeQuery, paths: readonly string[], auditTarget: AuditTarget) => Promise<void>;
  setTab: (tab: TabKey) => void;
  onOpenValues?: (key: string) => void;
  auditRecheck?: AuditTarget;
  indexStatus?: IndexStatus;
}
