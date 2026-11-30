import { contextBridge, ipcRenderer } from 'electron';
import type { NocturneApi } from '@nocturne/domain';

const api: NocturneApi = {
  invoke: ((command: string, ...args: unknown[]) =>
    ipcRenderer.invoke('nocturne:invoke', command, ...args)) as NocturneApi['invoke'],
  onCloseRequest: (handler) => {
    ipcRenderer.on('nocturne:close-requested', () => {
      void Promise.resolve()
        .then(handler)
        .then((r) => ipcRenderer.send('nocturne:close-ready', { unresolved: r.unresolved, forms: Array.isArray(r.forms) ? r.forms.map(String).slice(0, 20) : [] }))
        .catch(() => ipcRenderer.send('nocturne:close-ready', { unresolved: -1 }));
    });
  }
};

contextBridge.exposeInMainWorld('nocturne', api);