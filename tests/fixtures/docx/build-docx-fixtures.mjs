// Builds the original DOCX test fixtures for Task 9. Everything here is written for Nocturne (no third-party text or
// pictures). Run `node tests/fixtures/docx/build-docx-fixtures.mjs` to regenerate `observatory-notes.docx`; the output is
// deterministic, and the tests check that the committed file equals a fresh build.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { buildZip } from '../../../packages/documents/src/fixtures.ts';

/** A small solid-colour PNG (valid chunks, real zlib data). */
export function makePng(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const NS = `${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"`;
const r = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner, style, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${inner}</w:p>`;
const li = (text, numId, lvl) => p(r(text), 'ListParagraph', `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
const inlinePic = (rid, descr, tag = 'inline') => `<w:r><w:drawing><wp:${tag}><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Picture 1" descr="${descr}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:${tag}></w:drawing></w:r>`;

export const OBSERVATORY = {
  title: 'Notes from the Observatory',
  author: 'Ines Marrow',
  headings: [
    [1, 'Chapter One: The Long Night'], [2, 'Instruments'], [1, 'Chapter Two: Morning']
  ],
  png: makePng(8, 4, [200, 160, 40]),
  png2: makePng(4, 4, [30, 120, 200])
};

export function buildObservatoryDocx(over = {}) {
  const body = [
    p(r('Notes from the Observatory'), 'Title'),
    p(r('Chapter One: The Long Night'), 'Heading1'),
    p(`${r('The telescope was ')}${r('already warm', '<w:b/>')}${r(', and Ines wrote ')}${r('everything', '<w:i/>')}${r(' down. See the ')}<w:hyperlink r:id="rIdLink1">${r('almanac')}</w:hyperlink>${r('.')}`),
    p(`${r('One bad link: ')}<w:hyperlink r:id="rIdLink2">${r('click me')}</w:hyperlink>`),
    p(r('Instruments'), 'Heading2'),
    li('Brass sextant', 1, 0), li('Spare lens cap', 1, 1), li('Star chart', 1, 0),
    li('Align the mount', 2, 0), li('Find the pole star', 2, 0), li('Record the time', 2, 0),
    `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p>${r('Star')}</w:p></w:tc><w:tc><w:p>${r('Magnitude')}</w:p></w:tc></w:tr><w:tr><w:tc><w:p>${r('Vega')}</w:p></w:tc><w:tc><w:p>${r('0.03')}</w:p></w:tc></w:tr></w:tbl>`,
    p(`${r('The chart is below.')}${inlinePic('rIdImg1', 'Star chart')}`),
    p(r('Chapter Two: Morning'), 'Heading1'),
    p(`${r('Dawn came. ')}<w:ins w:id="1" w:author="Ines"><w:r><w:t>Added words stay. </w:t></w:r></w:ins><w:del w:id="2" w:author="Ines"><w:r><w:delText>Removed words go. </w:delText></w:r></w:del><w:commentRangeStart w:id="0"/>${r('A noted line.')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:footnoteReference w:id="1"/></w:r>`),
    p(`<w:r><w:drawing><wp:anchor><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent><w:p>${r('Boxed text')}</w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`),
    p('<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'),
    p(inlinePic('rIdEmf', 'Old drawing')),
    p('<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:link="rIdExtImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'),
    p(`${r('An equation: ')}<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>`),
    p(inlinePic('rIdImg2', 'Evening sky', 'anchor')),
    p(r('The end.')),
    '<w:sectPr><w:cols w:num="2"/></w:sectPr>'
  ].join('');
  const styles = `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>'
    + [1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join('')
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style></w:styles>';
  const lvl = (i, fmt) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/></w:lvl>`;
  const numbering = `<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${lvl(0, 'bullet')}${lvl(1, 'bullet')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${lvl(0, 'decimal')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rIdImg1" Type="${R}/image" Target="media/star-chart.png"/>`
    + `<Relationship Id="rIdImg2" Type="${R}/image" Target="media/evening.png"/>`
    + `<Relationship Id="rIdEmf" Type="${R}/image" Target="media/old-drawing.emf"/>`
    + `<Relationship Id="rIdExtImg" Type="${R}/image" Target="https://example.invalid/remote.png" TargetMode="External"/>`
    + `<Relationship Id="rIdLink1" Type="${R}/hyperlink" Target="https://example.org/almanac" TargetMode="External"/>`
    + `<Relationship Id="rIdLink2" Type="${R}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>`;
  return buildZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: '_rels/.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${over.title ?? OBSERVATORY.title}</dc:title><dc:creator>${OBSERVATORY.author}</dc:creator></cp:coreProperties>` },
    { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>` },
    { name: 'word/_rels/document.xml.rels', data: rels },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/comments.xml', data: `<w:comments ${W}><w:comment w:id="0" w:author="Ines"><w:p>${r('Check this line')}</w:p></w:comment></w:comments>` },
    { name: 'word/footnotes.xml', data: `<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p>${r('A footnote about the light.')}</w:p></w:footnote></w:footnotes>` },
    { name: 'word/header1.xml', data: `<w:hdr ${W}><w:p>${r('Observatory log')}</w:p></w:hdr>` },
    { name: 'word/media/star-chart.png', data: OBSERVATORY.png, store: true },
    { name: 'word/media/evening.png', data: OBSERVATORY.png2, store: true },
    { name: 'word/media/old-drawing.emf', data: Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.alloc(40, 7)]), store: true }
  ]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(dirname(fileURLToPath(import.meta.url)), 'observatory-notes.docx');
  writeFileSync(out, buildObservatoryDocx());
  console.log(`wrote ${out}`);
}
