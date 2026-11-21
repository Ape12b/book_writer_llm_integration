import { contextBridge, ipcRenderer } from 'electron';
import type { NocturneApi } from '@nocturne/domain';

const api: NocturneApi = {
  invoke: ((command: string, ...args: unknown[]) =>
    ipcRenderer.invoke('nocturne:invoke', command, ...args)) as NocturneApi['invoke']
};

contextBridge.exposeInMainWorld('nocturne', api);