import { call } from '../app/api';
import { SaveRegistry } from './saveController';

/** The one save registry of this window. Saves go through the validated `document:save` command. */
export const saves = new SaveRegistry({ save: (req) => call('document:save', req) });

/** Offers text as a file download (the OS asks where to save it). */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'recovered.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
