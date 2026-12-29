import type { MessageKey } from '../i18n/messages';
import type { Translate } from '../i18n';

const STORE_ERROR_KEYS: Record<string, MessageKey> = {
  TH_MINI_APP_CATALOG_SOURCE_NOT_FOUND: 'thMiniApps.store.errors.catalogSourceNotFound',
  TH_MINI_APP_CATALOG_SOURCE_DUPLICATE: 'thMiniApps.store.errors.catalogSourceDuplicate',
  TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE: 'thMiniApps.store.errors.catalogSourceImmutable',
  TH_MINI_APP_CATALOG_SOURCE_INVALID: 'thMiniApps.store.errors.catalogSourceInvalid',
  TH_MINI_APP_CATALOG_REFRESH_FAILED: 'thMiniApps.store.errors.catalogRefreshFailed',
  TH_MINI_APP_STORE_ENTRY_NOT_FOUND: 'thMiniApps.store.errors.entryNotFound',
  TH_MINI_APP_STORE_ENTRY_CONFLICT: 'thMiniApps.store.errors.entryConflict',
  TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE: 'thMiniApps.store.errors.capabilityUnavailable',
  TH_MINI_APP_STORE_DOWNLOAD_FAILED: 'thMiniApps.store.errors.downloadFailed',
  TH_MINI_APP_STORE_DOWNLOAD_DIGEST_MISMATCH: 'thMiniApps.store.errors.digestMismatch',
  TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH: 'thMiniApps.store.errors.sizeMismatch',
  TH_MINI_APP_STORE_MANIFEST_MISMATCH: 'thMiniApps.store.errors.manifestMismatch',
  TH_MINI_APP_STORE_DOWNGRADE: 'thMiniApps.store.errors.downgrade',
  TH_MINI_APP_STORE_VERSION_CONFLICT: 'thMiniApps.store.errors.versionConflict',
  TH_MINI_APP_STORE_LOCAL_MODIFICATIONS: 'thMiniApps.store.errors.localModifications',
  TH_MINI_APP_STORE_OPERATION_CONFLICT: 'thMiniApps.store.errors.operationConflict',
};

export function thMiniAppStoreErrorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : '';
}

export function thMiniAppStoreErrorMessage(error: unknown, t: Translate) {
  const code = thMiniAppStoreErrorCode(error);
  const key = STORE_ERROR_KEYS[code];
  if (key) return t(key);
  const status = error && typeof error === 'object' && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : undefined;
  if (status !== undefined && status >= 500) return t('thMiniApps.store.operationFailed');
  return error instanceof Error && error.message.trim()
    ? error.message
    : t('thMiniApps.store.operationFailed');
}
