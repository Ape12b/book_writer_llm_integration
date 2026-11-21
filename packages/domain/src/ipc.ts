import type { Project, SettingKey, SettingsSchema } from './index';
import type { Result } from './errors';

/**
 * Narrow, typed command surface between renderer and privileged main process.
 * Every command is listed here; the preload bridge exposes only these, and main validates payloads.
 */
export interface AppInfo {
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  schemaVersion: number;
}

export interface NocturneCommands {
  'app:info': { request: void; response: AppInfo };
  'project:list': { request: { includeArchived?: boolean } | void; response: Project[] };
  'project:create': { request: { title: string; author?: string; synopsis?: string; clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'project:createDemo': { request: { clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'settings:getAll': { request: void; response: SettingsSchema };
  'settings:set': { request: { key: SettingKey; value: SettingsSchema[SettingKey] }; response: SettingsSchema };
  'workspace:get': { request: { workspace: string }; response: Record<string, unknown> | null };
  'workspace:set': { request: { workspace: string; state: Record<string, unknown> }; response: null };
}

export type CommandName = keyof NocturneCommands;
export const COMMAND_NAMES: readonly CommandName[] = [
  'app:info', 'project:list', 'project:create', 'project:createDemo', 'settings:getAll', 'settings:set',
  'workspace:get', 'workspace:set'
];

export type NocturneApi = {
  invoke<C extends CommandName>(
    command: C,
    ...args: NocturneCommands[C]['request'] extends void ? [] : [NocturneCommands[C]['request']]
  ): Promise<Result<NocturneCommands[C]['response']>>;
};

export function isCommandName(value: unknown): value is CommandName {
  return typeof value === 'string' && (COMMAND_NAMES as readonly string[]).includes(value);
}