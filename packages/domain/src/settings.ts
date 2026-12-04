import { AppError } from './errors';
import { DEFAULT_READER_PREFS, isReaderPrefs, type ReaderPrefs } from './reader';
import { DEFAULT_PDF_ZOOM, isPdfZoom, type PdfZoom } from './pdf';
import { DEFAULT_RELEVANCE, isRelevancePolicy, type RelevancePolicy } from './chat';
import { DEFAULT_ATMOSPHERE, DEFAULT_DECAY_THRESHOLDS, isAtmospherePrefs, isDecayThresholds, isValidTimeZone, type AtmospherePrefs, type DecayThresholds } from './haunting';

export type SettingsSchema = {
  'reader.prefs': ReaderPrefs;
  /** PDF zoom (fit width, fit page or a percentage); one setting for all PDFs. */
  'reader.pdfZoom': PdfZoom;
  /** Allows the library to check internet availability and offer an explicitly chosen Books search. */
  'library.internetSearchAllowed': boolean;
  'ui.reducedMotion': 'system' | 'on' | 'off';
  'ui.animationPaused': boolean;
  'ui.animationSpeed': number;
  'ui.theme': 'dark' | 'light';
  'nav.lastRoute': string;
  'nav.activeProjectId': string | null;
  /** What counts as supporting sources for an assistant answer (Task 13a). Calibrated on one small corpus; see DEFAULT_RELEVANCE. */
  'ai.relevance': RelevancePolicy;
  /** Explicitly chosen saved model connection for the app assistant; null selects a configured default. */
  'ai.defaultConnectionId': string|null;
  'journal.aiSummaries': boolean;
  'journal.autoRefresh': boolean;
  'journal.summaryProfileId': string|null;
  /** Plunder & Prose atmosphere level and the separate ambience / character sound / jump scare switches (docs/HAUNTING_MODEL.md). Sounds and scares default off. */
  'atmosphere.prefs': AtmospherePrefs;
  /** The in-app emblem tarnishes after inactivity (computed on open/resume). The user can switch it off. */
  'atmosphere.emblemDecay': boolean;
  /** UTC ISO of the last real use of the app, or null before first use. Written by the app on open/resume/use, never by a background task. */
  'haunting.lastActiveAt': string | null;
  'haunting.thresholds': DecayThresholds;
  /** 'local' follows the computer; otherwise an IANA zone such as Europe/London. Goal schedules are evaluated in this zone. */
  'haunting.timeZone': string;
};
export type SettingKey = keyof SettingsSchema;

export const SETTING_DEFAULTS: SettingsSchema = {
  'reader.prefs': DEFAULT_READER_PREFS,
  'reader.pdfZoom': DEFAULT_PDF_ZOOM,
  'library.internetSearchAllowed': false,
  'ui.reducedMotion': 'system',
  'ui.animationPaused': false,
  'ui.animationSpeed': 1,
  'ui.theme': 'dark',
  'nav.lastRoute': '/academy',
  'nav.activeProjectId': null,
  'ai.relevance': DEFAULT_RELEVANCE,
  'ai.defaultConnectionId': null,
  'journal.aiSummaries': false,
  'journal.autoRefresh': false,
  'journal.summaryProfileId': null,
  'atmosphere.prefs': DEFAULT_ATMOSPHERE,
  'atmosphere.emblemDecay': true,
  'haunting.lastActiveAt': null,
  'haunting.thresholds': DEFAULT_DECAY_THRESHOLDS,
  'haunting.timeZone': 'local'
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const validators: { [K in SettingKey]: (v: unknown) => boolean } = {
  'reader.prefs': isReaderPrefs,
  'reader.pdfZoom': isPdfZoom,
  'library.internetSearchAllowed': (v) => typeof v === 'boolean',
  'ui.reducedMotion': (v) => v === 'system' || v === 'on' || v === 'off',
  'ui.animationPaused': (v) => typeof v === 'boolean',
  'ui.animationSpeed': (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.25 && v <= 2,
  'ui.theme': (v) => v === 'dark' || v === 'light',
  'nav.lastRoute': (v) => typeof v === 'string' && v.startsWith('/') && v.length <= 512 && !/[\u0000-\u001f]/.test(v),
  'nav.activeProjectId': (v) => v === null || isUuid(v),
  'ai.relevance': isRelevancePolicy,
  'ai.defaultConnectionId': (v) => v===null || isUuid(v),
  'journal.aiSummaries': (v) => typeof v==='boolean',
  'journal.autoRefresh': (v) => typeof v==='boolean',
  'journal.summaryProfileId': (v) => v===null || isUuid(v),
  'atmosphere.prefs': isAtmospherePrefs,
  'atmosphere.emblemDecay': (v) => typeof v === 'boolean',
  'haunting.lastActiveAt': (v) => v === null || (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))),
  'haunting.thresholds': isDecayThresholds,
  'haunting.timeZone': (v) => v === 'local' || isValidTimeZone(v)
};

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(validators, key);
}

export function assertSetting(key: unknown, value: unknown): asserts key is SettingKey {
  if (!isSettingKey(key)) throw new AppError('VALIDATION', 'Unknown setting');
  if (!validators[key](value)) throw new AppError('VALIDATION', `Invalid value for ${key}`);
}
