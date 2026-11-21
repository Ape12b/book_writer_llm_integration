export type SettingsSchema = {
    'ui.reducedMotion': 'system' | 'on' | 'off';
    'ui.animationPaused': boolean;
    'ui.animationSpeed': number;
    'ui.theme': 'dark' | 'light';
    'nav.lastRoute': string;
    'nav.activeProjectId': string | null;
};
export type SettingKey = keyof SettingsSchema;
export declare const SETTING_DEFAULTS: SettingsSchema;
export declare const isUuid: (v: unknown) => v is string;
export declare function isSettingKey(key: unknown): key is SettingKey;
export declare function assertSetting(key: unknown, value: unknown): asserts key is SettingKey;
