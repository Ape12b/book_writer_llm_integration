import type { NocturneApi } from '@nocturne/domain';
import { AppProvider } from './app/AppState';
import { Shell } from './app/Shell';

declare global {
  interface Window {
    nocturne: NocturneApi;
  }
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}