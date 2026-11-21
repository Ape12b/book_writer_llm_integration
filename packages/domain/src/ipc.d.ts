/**
 * Narrow, typed command surface between renderer and privileged main process.
 * Every command is listed here; the preload bridge exposes only these.
 */
export interface AppInfo {
    appVersion: string;
    electron: string;
    chrome: string;
    node: string;
    platform: string;
}
export interface NocturneCommands {
    'app:info': {
        request: void;
        response: AppInfo;
    };
}
export type CommandName = keyof NocturneCommands;
export declare const COMMAND_NAMES: readonly CommandName[];
export type NocturneApi = {
    invoke<C extends CommandName>(command: C, ...args: NocturneCommands[C]['request'] extends void ? [] : [NocturneCommands[C]['request']]): Promise<NocturneCommands[C]['response']>;
};
export declare function isCommandName(value: unknown): value is CommandName;
