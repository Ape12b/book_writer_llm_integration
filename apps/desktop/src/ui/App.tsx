import type { NocturneApi } from '@nocturne/domain';
import { useEffect } from 'react';
import { AppProvider } from './app/AppState';
import { Shell } from './app/Shell';
import { scheduleIdleCrewPreload } from './hub/crewRuntime';

declare global {
  interface Window {
    nocturne: NocturneApi;
  }
}

export function App() {
  useEffect(() => scheduleIdleCrewPreload(), []);
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
