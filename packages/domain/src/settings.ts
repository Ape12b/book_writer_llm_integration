import { AppError } from './errors';

export type SettingsSchema = {
  'ui.reducedMotion': 'system' | 'on' | 'off';
  'ui.animationPaused': boolean;
  'ui.animationSpeed': number;
  'ui.theme': 'dark' | 'light';
  'nav.lastRoute': string;
  'nav.activeProjectId': string | null;
};
export type SettingKey = keyof SettingsSchema;

export const SETTING_DEFAULTS: SettingsSchema = {
  'ui.reducedMotion': 'system',
  'ui.animationPaused': false,
  'ui.animationSpeed': 1,
  'ui.theme': 'dark',
  'nav.lastRoute': '/academy',
  'nav.activeProjectId': null
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const validators: { [K in SettingKey]: (v: unknown) => boolean } = {
  'ui.reducedMotion': (v) => v === 'system' || v === 'on' || v === 'off',
  'ui.animationPaused': (v) => typeof v === 'boolean',
  'ui.animationSpeed': (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.25 && v <= 2,
  'ui.theme': (v) => v === 'dark' || v === 'light',
  'nav.lastRoute': (v) => typeof v === 'string' && v.startsWith('/') && v.length <= 512 && !/[\u0000-\u001f]/.test(v),
  'nav.activeProjectId': (v) => v === null || isUuid(v)
};

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(validators, key);
}

export function assertSetting(key: unknown, value: unknown): asserts key is SettingKey {
  if (!isSettingKey(key)) throw new AppError('VALIDATION', 'Unknown setting');
  if (!validators[key](value)) throw new AppError('VALIDATION', `Invalid value for ${key}`);
}