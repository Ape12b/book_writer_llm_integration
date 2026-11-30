// Manuscript -> DOCX. Uses Word's built-in style names (Title, Heading 1..6, Quote, List Paragraph) and real numbering
// definitions, so the file opens as a normal Word document with a working navigation pane.
import type { ExportManuscript } from '@nocturne/domain';
import { zipBuffer, type ZipFile } from '../zip-writer';
import { buildModel, esc, type ExportImage, type ExportModel, type Inline, type XBlock } from './model';

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU_PER_PX = 9525;
const MAX_WIDTH_EMU = 6 * 914400; // 6 inches, inside Letter and A4 margins
const MAX_HEIGHT_EMU = 8 * 914400;

function runs(inl: Inline[]): string {
  return inl.map((i) => {
    if (i.br) return '<w:r><w:br/></w:r>';
    const props = `${i.bold ? '<w:b/>' : ''}${i.italic ? '<w:i/>' : ''}${i.strike ? '<w:strike/>' : ''}${i.underline ? '<w:u w:val="single"/>' : ''}`;
    // Tabs and line breaks inside text become Word elements; everything else is escaped.
    const parts = (i.text ?? '').split(/(\t|\n)/).map((p) => (p === '\t' ? '<w:tab/>' : p === '\n' ? '<w:br/>' : p ? `<w:t xml:space="preserve">${esc(p)}</w:t>` : '')).join('');
    return parts ? `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${parts}</w:r>` : '';
  }).join('');
}

const para = (style: string | null, inl: Inline[], extra = ''): string =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${runs(inl)}</w:p>`;

function picture(img: ExportImage, rid: string, n: number): string {
  let cx = img.width * EMU_PER_PX;
  let cy = img.height * EMU_PER_PX;
  const scale = Math.min(1, MAX_WIDTH_EMU / cx, MAX_HEIGHT_EMU / cy);
  cx = Math.max(EMU_PER_PX, Math.round(cx * scale));
  cy = Math.max(EMU_PER_PX, Math.round(cy * scale));
  return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>`
    + `<wp:docPr id="${n}" name="Picture ${n}" descr="${esc(img.alt)}"/>`
    + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
    + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`
    + `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function styles(): string {
  const heading = (n: number): string => {
    const size = [40, 34, 30, 28, 26, 24][n - 1]!;
    return `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>`
      + `<w:pPr><w:keepNext/><w:keepLines/>${n === 1 ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${n === 1 ? 480 : 360}" w:after="160"/><w:outlineLvl w:val="${n - 1}"/></w:pPr>`
      + `<w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Georgia" w:cs="Georgia"/><w:sz w:val="23"/><w:szCs w:val="23"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="10"/><w:qFormat/><w:pPr><w:spacing w:before="2400" w:after="240"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="11"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
${[1, 2, 3, 4, 5, 6].map(heading).join('\n')}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="80"/><w:contextualSpacing/></w:pPr></w:style>
</w:styles>`;
}

/** abstractNum 0 = bullets, abstractNum 1 = decimal; every ordered list gets its own w:num so numbering restarts at 1. */
function numbering(orderedLists: { id: number; depth: number }[]): string {
  const level = (i: number, fmt: string, text: string): string =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const bullets = Array.from({ length: 9 }, (_, i) => level(i, 'bullet', '•')).join('');
  const decimals = Array.from({ length: 9 }, (_, i) => level(i, 'decimal', `%${i + 1}.`)).join('');
  const nums = orderedLists.map((l) => `<w:num w:numId="${l.id + 1}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${l.depth}"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${NS_W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${bullets}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${decimals}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${nums}</w:numbering>`;
}

export interface BuiltExport { bytes: Buffer; model: ExportModel }

export async function writeDocx(m: ExportManuscript, signal?: AbortSignal, onChapter?: (done: number, total: number) => void): Promise<BuiltExport> {
  const model = await buildModel(m, signal, onChapter);
  const files: ZipFile[] = [];
  const media: { name: string; img: ExportImage }[] = [];
  const orderedLists = new Map<number, { id: number; depth: number }>();
  const body: string[] = [];
  body.push(para('Title', [{ text: model.title }]));
  if (model.author) body.push(para('Subtitle', [{ text: model.author }]));
  let picN = 0;
  for (const b of model.blocks as XBlock[]) {
    if (b.t === 'heading') body.push(para(`Heading${b.level}`, b.inl, b.pageBreak ? '<w:pageBreakBefore/>' : ''));
    else if (b.t === 'p') body.push(para(null, b.inl));
    else if (b.t === 'quote') body.push(para('Quote', b.inl));
    else if (b.t === 'li') {
      let numId = 1;
      if (b.ordered) {
        let l = orderedLists.get(b.list);
        if (!l) { l = { id: orderedLists.size + 1, depth: b.depth }; orderedLists.set(b.list, l); }
        numId = l.id + 1;
      }
      body.push(para('ListParagraph', b.inl, `<w:numPr><w:ilvl w:val="${b.depth}"/><w:numId w:val="${numId}"/></w:numPr>`));
    } else {
      picN++;
      const name = `image${picN}.${b.img.mediaType === 'image/png' ? 'png' : b.img.mediaType === 'image/gif' ? 'gif' : 'jpeg'}`;
      media.push({ name, img: b.img });
      body.push(picture(b.img, `rIdImg${picN}`, picN));
    }
  }
  const sect = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join('')}${sect}</w:body></w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="${NS_R}/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="${NS_R}/numbering" Target="numbering.xml"/>${media.map((x, i) => `<Relationship Id="rIdImg${i + 1}" Type="${NS_R}/image" Target="media/${x.name}"/>`).join('')}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(model.title)}</dc:title><dc:creator>${esc(model.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${m.modifiedAt.replace(/\.\d+Z$/, 'Z')}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${m.modifiedAt.replace(/\.\d+Z$/, 'Z')}</dcterms:modified></cp:coreProperties>`;
  files.push(
    { name: '[Content_Types].xml', data: types },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${NS_R}/extended-properties" Target="docProps/app.xml"/></Relationships>` },
    { name: 'word/document.xml', data: document },
    { name: 'word/_rels/document.xml.rels', data: rels },
    { name: 'word/styles.xml', data: styles() },
    { name: 'word/numbering.xml', data: numbering([...orderedLists.values()]) },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Nocturne</Application></Properties>` },
    ...media.map((x): ZipFile => ({ name: `word/media/${x.name}`, data: x.img.bytes, store: true }))
  );
  return { bytes: zipBuffer(files, signal), model };
}
