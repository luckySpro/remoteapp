import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Provider } from '../shared.js'
import { PublicError, translatorSchema } from './provider.js'

// The credential store owns the *whole* record. A local DB edit must never
// redirect an existing key to a different provider.
export type CredentialStore = {
  read: (slot: string) => Promise<string>
  write: (slot: string, value: string) => Promise<void>
  remove: (slot: string) => Promise<void>
}

export class TranslatorSettings {
  current?: Provider
  issue?: string
  private slot?: string
  private busy = false

  constructor(private db: DatabaseSync, private store: CredentialStore) {
    db.exec('CREATE TABLE IF NOT EXISTS translator_ref (id INTEGER PRIMARY KEY CHECK (id=1), slot TEXT NOT NULL)')
    const row = db.prepare('SELECT slot FROM translator_ref WHERE id=1').get()
    if (row) this.slot = z.uuid().parse(row.slot)
  }

  async load() {
    if (!this.slot) return
    if (this.busy) throw new PublicError('正在更新翻译配置。', 409)
    this.busy = true
    try {
      const value = await this.store.read(this.slot)
      const parsed = translatorSchema().parse(JSON.parse(value))
      if (!parsed.translator) throw new Error('Invalid record')
      this.current = parsed.translator
      this.issue = undefined
    } catch {
      this.current = undefined
      this.issue = '无法读取已保存的翻译配置。请解锁系统凭据库后重新载入，或重新填写并保存。'
    } finally {
      this.busy = false
    }
  }

  async save(body: unknown) {
    if (this.busy) throw new PublicError('正在更新翻译配置。', 409)
    const result = translatorSchema(this.current).safeParse(body)
    if (!result.success)
      throw new PublicError('请检查翻译服务的 Base URL、模型 ID 和密钥。首次配置或更换地址需填写密钥。')
    const next = result.data.translator
    this.busy = true
    try {
      if (next) {
        const slot = this.slot ?? crypto.randomUUID()
        await this.store.write(slot, JSON.stringify({ translator: next }))
        if (!this.slot) {
          try {
            this.db.prepare('INSERT INTO translator_ref(id,slot) VALUES(1,?)').run(slot)
          } catch (error) {
            await this.store.remove(slot)
            throw error
          }
          this.slot = slot
        }
      } else if (this.slot) {
        await this.store.remove(this.slot)
        this.current = undefined
        this.db.exec('DELETE FROM translator_ref WHERE id=1')
        this.slot = undefined
      }
      this.current = next ?? undefined
      this.issue = undefined
    } catch (error) {
      if (error instanceof PublicError) throw error
      throw new PublicError(
        next
          ? '翻译配置未保存。请检查控制端的系统凭据库是否可用、已解锁并允许写入。'
          : '无法完成停用。请检查控制端系统凭据库的删除权限。',
        503,
      )
    } finally {
      this.busy = false
    }
  }
}
