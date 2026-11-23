export function makePng(width: number, height: number, rgb: [number, number, number]): Buffer;
export const OBSERVATORY: { title: string; author: string; headings: [number, string][]; png: Buffer; png2: Buffer };
export function buildObservatoryDocx(over?: { title?: string }): Buffer;
