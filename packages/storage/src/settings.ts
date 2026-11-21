import { AppError, SETTING_DEFAULTS, assertSetting, type SettingKey, type SettingsSchema } from '@nocturne/domain';
import { type Db, all, get, now, run } from './db';

export class SettingsRepository {
  constructor(private readonly db: Db) {}

  get<K extends SettingKey>(key: K): SettingsSchema[K] {
    const r = get(this.db, 'SELECT value_json FROM settings WHERE key = ?', key);
    if (!r) return SETTING_DEFAULTS[key];
    try {
      const v = JSON.parse(r.value_json as string);
      assertSetting(key, v);
      return v as SettingsSchema[K];
    } catch {
      return SETTING_DEFAULTS[key]; // unreadable or no-longer-valid value falls back to default
    }
  }

  set<K extends SettingKey>(key: K, value: SettingsSchema[K]): void {
    assertSetting(key, value);
    run(this.db,
      `INSERT INTO settings (key,value_json,updated_at) VALUES (?,?,?)
       ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
      key, JSON.stringify(value), now());
  }

  all(): SettingsSchema {
    const out = { ...SETTING_DEFAULTS };
    for (const r of all(this.db, 'SELECT key FROM settings')) {
      const k = r.key as string;
      if (k in SETTING_DEFAULTS) (out as Record<string, unknown>)[k] = this.get(k as SettingKey);
    }
    return out;
  }

  getWorkspace(workspace: string): Record<string, unknown> | null {
    const r = get(this.db, 'SELECT state_json FROM workspace_state WHERE workspace = ?', checkWorkspace(workspace));
    return r ? (JSON.parse(r.state_json as string) as Record<string, unknown>) : null;
  }

  setWorkspace(workspace: string, state: Record<string, unknown>): void {
    const json = JSON.stringify(state);
    if (json.length > 64 * 1024) throw new AppError('VALIDATION', 'Workspace state too large');
    run(this.db,
      `INSERT INTO workspace_state (workspace,state_json,updated_at) VALUES (?,?,?)
       ON CONFLICT(workspace) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at`,
      checkWorkspace(workspace), json, now());
  }
}

function checkWorkspace(w: string): string {
  if (typeof w !== 'string' || !/^[a-z]{2,16}(:[A-Za-z0-9-]{1,64})?$/.test(w)) {
    throw new AppError('VALIDATION', 'Invalid workspace key');
  }
  return w;
}