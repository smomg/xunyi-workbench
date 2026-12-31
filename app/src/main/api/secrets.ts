/**
 * secretsApi —— 凭据库的界面入口。
 *
 * 硬规矩：**值只进不出**。写入可以，读回来只给键名与时间。
 */

import type { SecretBackendInfo, SecretMetaRow } from '@shared/ipc-contract'
import { getAppMeta } from '../app-meta.ts'
import { isDpapiAvailable } from '../secrets/dpapi.ts'
import { getSecretStore, type SecretStore } from '../secrets/store.ts'

function store(): SecretStore {
  return getSecretStore()
}

export const secretsApi = {
  async list(): Promise<SecretMetaRow[]> {
    return store().list()
  },

  async set(req: { ref: string; value: string }): Promise<SecretMetaRow> {
    return store().set(req.ref, req.value)
  },

  async remove(req: { ref: string }): Promise<{ removed: boolean }> {
    return { removed: store().remove(req.ref) }
  },

  async backend(): Promise<SecretBackendInfo> {
    return {
      available: await isDpapiAvailable(),
      file: store().file,
      platform: `${process.platform} ${process.arch} · ${getAppMeta().name}`,
    }
  },
}
