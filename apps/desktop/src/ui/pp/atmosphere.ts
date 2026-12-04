import { atmosphereGates, type AtmosphereGates, type SettingsSchema } from '@nocturne/domain';

/** The one place components ask what atmosphere allows. Pass the reduced-motion flag the Shell already resolved. */
export const gatesFromSettings = (settings: Pick<SettingsSchema, 'atmosphere.prefs'>, reducedMotion: boolean): AtmosphereGates =>
  atmosphereGates(settings['atmosphere.prefs'], reducedMotion);
