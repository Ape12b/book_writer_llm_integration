import { AppError } from './errors';
import { DEFAULT_READER_PREFS, isReaderPrefs, type ReaderPrefs } from './reader';
import { DEFAULT_PDF_ZOOM, isPdfZoom, type PdfZoom } from './pdf';
import { DEFAULT_RELEVANCE, isRelevancePolicy, type RelevancePolicy } from './chat';

export type SettingsSchema = {
  'reader.prefs': ReaderPrefs;
  /** PDF zoom (fit width, fit page or a percentage); one setting for all PDFs. */
  'reader.pdfZoom': PdfZoom;
  'ui.reducedMotion': 'system' | 'on' | 'off';
  'ui.animationPaused': boolean;
  'ui.animationSpeed': number;
  'ui.theme': 'dark' | 'light';
  'nav.lastRoute': string;
  'nav.activeProjectId': string | null;
  /** What counts as supporting sources for an assistant answer (Task 13a). Calibrated on one small corpus; see DEFAULT_RELEVANCE. */
  'ai.relevance': RelevancePolicy;
};
export type SettingKey = keyof SettingsSchema;

export const SETTING_DEFAULTS: SettingsSchema = {
  'reader.prefs': DEFAULT_READER_PREFS,
  'reader.pdfZoom': DEFAULT_PDF_ZOOM,
  'ui.reducedMotion': 'system',
  'ui.animationPaused': false,
  'ui.animationSpeed': 1,
  'ui.theme': 'dark',
  'nav.lastRoute': '/academy',
  'nav.activeProjectId': null,
  'ai.relevance': DEFAULT_RELEVANCE
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const validators: { [K in SettingKey]: (v: unknown) => boolean } = {
  'reader.prefs': isReaderPrefs,
  'reader.pdfZoom': isPdfZoom,
  'ui.reducedMotion': (v) => v === 'system' || v === 'on' || v === 'off',
  'ui.animationPaused': (v) => typeof v === 'boolean',
  'ui.animationSpeed': (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.25 && v <= 2,
  'ui.theme': (v) => v === 'dark' || v === 'light',
  'nav.lastRoute': (v) => typeof v === 'string' && v.startsWith('/') && v.length <= 512 && !/[\u0000-\u001f]/.test(v),
  'nav.activeProjectId': (v) => v === null || isUuid(v),
  'ai.relevance': isRelevancePolicy
};

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(validators, key);
}

export function assertSetting(key: unknown, value: unknown): asserts key is SettingKey {
  if (!isSettingKey(key)) throw new AppError('VALIDATION', 'Unknown setting');
  if (!validators[key](value)) throw new AppError('VALIDATION', `Invalid value for ${key}`);
}