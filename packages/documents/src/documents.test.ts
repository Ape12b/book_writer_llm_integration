import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppError } from '@nocturne/domain';
import { detectDocument } from './detect';
import { buildDocx, buildEpub, buildPdf, buildZip } from './fixtures';
import { elementTexts, xmlText } from './xml';
import { ZipArchive, normalizeArchivePath } from './zip';

const dir = mkdtempSync(join(tmpdir(), 'nocturne-docs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (bytes: Buffer | string, name = `f${++n}.bin`): string => {
  const p = join(dir, `${++n}-${name}`);
  writeFileSync(p, bytes);
  return p;
};
const kindOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return String(e.details.kind);
    throw e;
  }
  return 'none';
};

describe('normalizeArchivePath', () => {
  it('accepts ordinary relative paths and strips one trailing slash', () => {
    expect(normalizeArchivePath('OEBPS/text/ch1.xhtml')).toBe('OEBPS/text/ch1.xhtml');
    expect(normalizeArchivePath('META-INF/')).toBe('META-INF');
  });
  it.each([
    '../evil.txt', 'a/../../evil', '/etc/passwd', 'C:/Windows/x', 'c:evil', '\\\\server\\share\\x', 'a\\b', 'a//b', './a', 'a/./b',
    'a/b:stream', 'CON', 'dir/nul.txt', 'trailing./x', 'space /x', 'a\u0000b', 'a\nb', '', '/'
  ])('rejects %j', (name) => {
    expect(normalizeArchivePath(name)).toBeNull();
  });
  it('never returns a path that escapes, for many generated names', () => {
    // Seeded pseudo-random names built from path-like fragments: whatever is accepted must stay inside a folder.
    let seed = 12345;
    const rnd = (m: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % m;
    const frags = ['a', 'b.txt', '..', '.', '', 'C:', '/', '\\', 'con', 'x y', 'é', '%2e%2e', '...', 'dir'];
    for (let i = 0; i < 5000; i++) {
      const name = Array.from({ length: 1 + rnd(5) }, () => frags[rnd(frags.length)]).join(rnd(2) ? '/' : '');
      const out = normalizeArchivePath(name);
      if (out === null) continue;
      expect(out.startsWith('/')).toBe(false);
      expect(out.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && !/[\\:]/.test(p))).toBe(true);
    }
  });
});

describe('ZipArchive limits', () => {
  it('reads stored and deflated entries and verifies CRC', () => {
    const zip = ZipArchive.open(file(buildZip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.txt', data: 'world', store: true }])));
    expect(zip.entries.map((e) => e.path)).toEqual(['a.txt', 'dir/b.txt']);
    expect(zip.readText('a.txt')).toBe('hello');
    expect(zip.readText('dir/b.txt')).toBe('world');
    zip.close();
  });
  it('rejects zip-slip, absolute and case-insensitive duplicate names as unsafe', () => {
    expect(kindOf(() => ZipArchive.open(file(buildZip([{ name: '../outside.txt', data: 'x' }]))))).toBe('unsafe_archive');
    expect(kindOf(() => ZipArchive.open(file(buildZip([{ name: '/abs.txt', data: 'x' }]))))).toBe('unsafe_archive');
    expect(kindOf(() => ZipArchive.open(file(buildZip([{ name: 'A.txt', data: 'x' }, { name: 'a.TXT', data: 'y' }]))))).toBe('unsafe_archive');
  });
  it('enforces entry-count and size limits before reading anything', () => {
    const many = buildZip(Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' })));
    expect(kindOf(() => ZipArchive.open(file(many), { maxEntries: 10 }))).toBe('unsafe_archive');
    const big = buildZip([{ name: 'big.bin', data: 'x', declare: { uncompressedSize: 2 * 1024 * 1024 * 1024 } }]);
    expect(kindOf(() => ZipArchive.open(file(big)))).toBe('unsafe_archive');
    const ratio = buildZip([{ name: 'bomb.bin', data: 'x', declare: { uncompressedSize: 900 * 1024 * 1024, compressedSize: 100 } }]);
    expect(kindOf(() => ZipArchive.open(file(ratio)))).toBe('unsafe_archive');
  });
  it('stops a real decompression bomb at the read cap and rejects a lying size or CRC', () => {
    const bomb = buildZip([{ name: 'z.txt', data: Buffer.alloc(3 * 1024 * 1024, 0x61) }]);
    expect(kindOf(() => ZipArchive.open(file(bomb)))).toBe('unsafe_archive'); // a genuine ~1000:1 entry is refused by the ratio rule at open
    const zip = ZipArchive.open(file(bomb), { maxRatio: 1e9 });
    expect(kindOf(() => zip.read('z.txt', 1024))).toBe('unsafe_archive');
    zip.close();
    const lying = ZipArchive.open(file(buildZip([{ name: 'l.txt', data: Buffer.alloc(200_000, 0x62), declare: { uncompressedSize: 10 } }])));
    expect(kindOf(() => lying.read('l.txt'))).toMatch(/unsafe_archive|parse_error/);
    lying.close();
    const badCrc = ZipArchive.open(file(buildZip([{ name: 'c.txt', data: 'abc', declare: { crc32: 1 } }])));
    expect(kindOf(() => badCrc.read('c.txt'))).toBe('parse_error');
    badCrc.close();
  });
  it('reports encrypted archive entries and truncated files with distinct kinds', () => {
    expect(kindOf(() => ZipArchive.open(file(buildZip([{ name: 'a.txt', data: 'x', declare: { flags: 1 } }]))))).toBe('encrypted');
    const full = buildEpub();
    expect(kindOf(() => ZipArchive.open(file(full.subarray(0, full.length - 40))))).toBe('parse_error');
  });
});

describe('xml helpers', () => {
  it('decodes predefined and numeric entities but never expands custom ones', () => {
    expect(xmlText('Tom &amp; Jerry &#x263A; &#65; &custom;')).toBe('Tom & Jerry ☺ A &custom;');
    expect(elementTexts('<dc:title>A &lt;b&gt;</dc:title><title>B</title>', 'title')).toEqual(['A <b>', 'B']);
    expect(xmlText('<![CDATA[<x> & y]]>')).toBe('<x> & y');
  });
});

describe('detectDocument', () => {
  it('reads EPUB metadata and layout', () => {
    const d = detectDocument(file(buildEpub({ title: 'Ash & Ember', author: 'Mira Vale', language: 'en-GB' })), 'x.epub');
    expect(d).toMatchObject({ format: 'epub', title: 'Ash & Ember', author: 'Mira Vale', mediaType: 'application/epub+zip' });
    expect(d.metadata).toMatchObject({ language: 'en-GB', layout: 'reflowable', version: '3.0', publisher: 'Nocturne Test Press' });
    expect(detectDocument(file(buildEpub({ fixedLayout: true })), 'x.epub').metadata.layout).toBe('fixed');
  });
  it('detects by content, not by name', () => {
    expect(detectDocument(file(buildEpub()), 'weird-name.dat').format).toBe('epub');
    expect(detectDocument(file(buildPdf()), 'noext').format).toBe('pdf');
  });
  it('reads PDF title and author and falls back to the file name', () => {
    expect(detectDocument(file(buildPdf({ title: 'Orbit Almanac', author: 'Tomas Wren' })), 'a.pdf')).toMatchObject({ format: 'pdf', title: 'Orbit Almanac', author: 'Tomas Wren' });
    const bare = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n');
    expect(detectDocument(file(bare), 'my_notes.pdf').title).toBe('my notes');
  });
  it('reads DOCX properties and notes comments', () => {
    const d = detectDocument(file(buildDocx({ title: 'Observatory', author: 'Ines', comments: true })), 'x.docx');
    expect(d).toMatchObject({ format: 'docx', title: 'Observatory', author: 'Ines' });
    expect(d.metadata.notices.join(' ')).toMatch(/comments/);
  });
  it('gives each failure its own kind', () => {
    expect(kindOf(() => detectDocument(file(buildEpub({ drm: true })), 'a.epub'))).toBe('encrypted');
    expect(detectDocument(file(buildEpub({ fontObfuscation: true })), 'a.epub').format).toBe('epub');
    expect(kindOf(() => detectDocument(file(buildPdf({ encrypted: true })), 'a.pdf'))).toBe('encrypted');
    expect(kindOf(() => detectDocument(file(buildPdf({ truncated: true })), 'a.pdf'))).toBe('parse_error');
    expect(kindOf(() => detectDocument(file(buildEpub({ noSpine: true })), 'a.epub'))).toBe('parse_error');
    expect(kindOf(() => detectDocument(file(buildDocx({ omitDocument: true })), 'a.docx'))).toBe('parse_error');
    expect(kindOf(() => detectDocument(file('not a pdf at all'), 'fake.pdf'))).toBe('parse_error');
    expect(kindOf(() => detectDocument(file('plain text'), 'notes.txt'))).toBe('unsupported_format');
    expect(kindOf(() => detectDocument(file(buildDocx({ macro: true })), 'a.docm'))).toBe('unsupported_format');
    expect(kindOf(() => detectDocument(file(buildZip([{ name: 'x.txt', data: 'x' }])), 'a.zip'))).toBe('unsupported_format');
    expect(kindOf(() => detectDocument(file(buildEpub({ extra: [{ name: '../x', data: 'x' }] })), 'a.epub'))).toBe('unsafe_archive');
  });
  it('tells encrypted Office packages from legacy .doc and recognises Kindle files', () => {
    const cfb = (extra: Buffer) => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512), extra]);
    expect(kindOf(() => detectDocument(file(cfb(Buffer.from('EncryptedPackage', 'utf16le'))), 'secret.docx'))).toBe('encrypted');
    expect(kindOf(() => detectDocument(file(cfb(Buffer.alloc(8))), 'old.doc'))).toBe('unsupported_format');
    const mobi = Buffer.alloc(100);
    mobi.write('BOOKMOBI', 60, 'latin1');
    expect(kindOf(() => detectDocument(file(mobi), 'b.azw3'))).toBe('unsupported_format');
  });
});
