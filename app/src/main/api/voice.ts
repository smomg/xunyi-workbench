/**
 * voiceApi —— 角色音色的应用层入口（功能设计 6.5 / 硬约束 3）。
 *
 * 只做「会话 + 领域函数」的拼装；文件选择框由 Main 层注入到 handlers，
 * 这里接收文件绝对路径（测试可直接传路径）。
 *
 * 音色是**拆镜阶段的输入之一**：角色级默认值（描述 + 可选样本），
 * 单镜覆盖写在 `doc_shot.voice_cfg_json`，解析走 `resolveShotVoice()`。
 */

import type { ShotVoiceResolved, VoiceProfile, VoiceReferenceDetail } from '@shared/ipc-contract'
import { withSession } from './session.ts'
import {
  getVoiceProfile,
  getVoiceReference,
  importVoiceReference,
  removeVoiceReference,
  resolveShotVoice,
  setVoiceProfile,
} from '../project/voice.ts'

export const voiceApi = {
  async get(req: { root: string; characterBizId: string }): Promise<VoiceReferenceDetail | null> {
    return withSession(req.root, (db) => getVoiceReference(db, req.characterBizId))
  },

  /** 角色音色设定（描述 + 样本）；都没有时 null（不伪造） */
  async getProfile(req: { root: string; characterBizId: string }): Promise<VoiceProfile | null> {
    return withSession(req.root, (db) => getVoiceProfile(db, req.characterBizId))
  },

  /** 设置 / 清空角色音色描述（参考样本走 import） */
  async setProfile(req: {
    root: string
    characterBizId: string
    description: string | null
  }): Promise<VoiceProfile | null> {
    return withSession(req.root, (db) =>
      setVoiceProfile(db, {
        characterBizId: req.characterBizId,
        description: req.description,
      }),
    )
  },

  /** 解析镜头音色：单镜覆盖优先，否则角色默认；都没有 -> source='missing' */
  async resolveShot(req: { root: string; shotBizId: string }): Promise<ShotVoiceResolved> {
    return withSession(req.root, (db) => resolveShotVoice(db, req.shotBizId))
  },

  async import(req: {
    root: string
    characterBizId: string
    file: string
  }): Promise<VoiceReferenceDetail> {
    return withSession(req.root, (db) =>
      importVoiceReference(db, req.root, {
        characterBizId: req.characterBizId,
        file: req.file,
      }),
    )
  },

  async remove(req: { root: string; characterBizId: string }): Promise<{ removed: boolean }> {
    return withSession(req.root, (db) => removeVoiceReference(db, req.characterBizId))
  },
}
