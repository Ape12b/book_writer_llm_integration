"""Create clearly labelled EPUB/DOCX conversions and a small image-only OCR fixture.

Uses the verified full public-domain source texts and their unmodified licences.
Run with the Codex bundled Python; no app data or external service is touched.
"""
from pathlib import Path
from datetime import datetime, timezone
from html import escape
from io import BytesIO
import hashlib
import json
import re
import sys
import zipfile

from docx import Document
from docx.shared import Inches, Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from pypdf import PdfReader
import pypdfium2 as pdfium
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'manifest.json'
REPORTS = ROOT / 'verification'
REPORTS.mkdir(exist_ok=True)


def read_text(path):
    raw = path.read_bytes()
    try:
        return raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        return raw.decode('iso-8859-1')


def paragraphs(text):
    # Keep the source's words and paragraph boundaries; reflow plain-text line wrapping.
    for block in re.split(r'\n[ \t]*\n+', text.replace('\r\n', '\n').replace('\r', '\n')):
        block = block.strip('\n')
        if block.strip():
            yield re.sub(r'[ \t]*\n[ \t]*', ' ', block).strip()


def units(source):
    normalized = source.replace('\r\n', '\n').replace('\r', '\n')
    start = re.search(r'^\*\*\* START OF (?:THIS |THE )?PROJECT GUTENBERG.*?\*\*\*\s*$', normalized, re.M)
    end = re.search(r'^\*\*\* END OF (?:THIS |THE )?PROJECT GUTENBERG.*?\*\*\*\s*$', normalized, re.M)
    text = normalized[start.end() if start else 0:end.start() if end else len(normalized)].strip()
    headings = list(re.finditer(r'^[ \t]*((?:CHAPTER|Chapter|Letter)\s+(?:[IVXLCDM]+|\d+)(?:[. :]\s*[^\n]*)?)[ \t]*$', text, re.M))
    if not headings:
        return [('Complete text', list(paragraphs(text)))], text
    # The first chapter/letter appears twice when a plain-text contents list exists.
    first = headings[0].group(1).strip()
    first_hits = [h for h in headings if h.group(1).strip() == first]
    body_start = first_hits[-1].start()
    body_headings = [h for h in headings if h.start() >= body_start]
    result = []
    front = list(paragraphs(text[:body_start]))
    if front:
        result.append(('Original front matter', front))
    for i, h in enumerate(body_headings):
        body = text[h.end():body_headings[i+1].start() if i + 1 < len(body_headings) else len(text)]
        result.append((h.group(1).strip(), list(paragraphs(body))))
    return result, text


def conversion_record(book, fmt, path, source_record):
    raw = path.read_bytes()
    return dict(format=fmt, path=path.relative_to(ROOT).as_posix(), conversion=True,
                conversionMethod='Local conversion from the complete public-domain Project Gutenberg source text; not a downloaded publisher edition.',
                generator='python-docx' if fmt == 'docx' else 'Python standard-library EPUB 3 packager',
                sourcePath=source_record['path'], sourceSha256=source_record['sha256'], url=source_record['url'],
                licencePath=f"sources/{book['slug']}-LICENSE.txt", bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())


def source_note(book, source_record):
    return [
        'Prose & Plunder sample edition',
        'This is a local format conversion of the complete public-domain source text, not a downloaded publisher edition. Original wording is retained; print layout and illustrations are not reproduced.',
        f"Source: {source_record['url']}",
        f"Source SHA-256: {source_record['sha256']}",
        'Project Gutenberg attribution and licence are retained in the final section and beside the original source text.'
    ]


def write_docx(book, chapters, source_record, licence):
    document = Document()
    section = document.sections[0]
    section.page_width, section.page_height = Inches(8.5), Inches(11)
    section.top_margin = section.bottom_margin = section.left_margin = section.right_margin = Inches(1)
    for style_name in ['Normal', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Footer']:
        style = document.styles[style_name]
        style.font.name = 'Times New Roman'
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for name in ['asciiTheme', 'hAnsiTheme', 'eastAsiaTheme', 'cstheme']:
            fonts.attrib.pop(qn('w:' + name), None)
        for name in ['ascii', 'hAnsi', 'eastAsia', 'cs']:
            fonts.set(qn('w:' + name), 'Times New Roman')
        style.font.color.rgb = __import__('docx.shared', fromlist=['RGBColor']).RGBColor(0, 0, 0)
    normal = document.styles['Normal']
    normal.font.size = Pt(12)
    normal.paragraph_format.line_spacing = 1.1
    normal.paragraph_format.space_before, normal.paragraph_format.space_after = Pt(0), Pt(6)
    document.styles['Title'].font.size = Pt(18)
    document.styles['Heading 1'].font.size = Pt(15)
    document.styles['Heading 1'].paragraph_format.page_break_before = True
    document.styles['Heading 1'].paragraph_format.keep_with_next = True
    document.styles['Heading 1'].paragraph_format.space_before = Pt(12)
    for border in document.styles['Title'].element.xpath('./w:pPr/w:pBdr/w:bottom'):
        border.set(qn('w:val'), 'nil')
    document.add_paragraph(book['title'], 'Title')
    document.add_paragraph(book['author'], 'Subtitle')
    for text in source_note(book, source_record):
        document.add_paragraph(text)
    for title, blocks in chapters:
        document.add_paragraph(title, 'Heading 1')
        for text in blocks:
            document.add_paragraph(text)
    document.add_paragraph('Source licence and attribution', 'Heading 1')
    for text in paragraphs(licence):
        document.add_paragraph(text)
    footer = section.footer.paragraphs[0]
    footer.alignment = 1
    field = OxmlElement('w:fldSimple')
    field.set(qn('w:instr'), 'PAGE')
    footer._p.append(field)
    document.core_properties.title = book['title']
    document.core_properties.author = book['author']
    document.core_properties.subject = 'Public-domain classic, local sample conversion'
    document.core_properties.comments = 'Source and conversion details are retained in sample-books/manifest.json.'
    path = ROOT / f"{book['slug']}.docx"
    document.save(path)
    return path


def write_epub(book, chapters, source_record, licence):
    identifier = f"urn:prose-and-plunder:classic:{book['id']}:{source_record['sha256'][:16]}"
    chapter_units = [('Source and conversion', source_note(book, source_record))] + chapters + [('Source licence and attribution', list(paragraphs(licence)))]
    modified = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    title = escape(book['title'])
    xhtml = lambda heading, body: ('<?xml version="1.0" encoding="UTF-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">'
        f'<head><title>{escape(heading)}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head><body>{body}</body></html>')
    manifest_items = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>', '<item id="css" href="styles.css" media-type="text/css"/>']
    spine_items, nav_items, pages = [], [], []
    for i, (heading, blocks) in enumerate(chapter_units):
        name = f'section-{i+1}.xhtml'
        body = f'<h1 id="start">{escape(heading)}</h1>' + ''.join(f'<p>{escape(text)}</p>' for text in blocks)
        pages.append((name, xhtml(heading, body)))
        manifest_items.append(f'<item id="section{i+1}" href="{name}" media-type="application/xhtml+xml"/>')
        spine_items.append(f'<itemref idref="section{i+1}"/>')
        nav_items.append(f'<li><a href="{name}#start">{escape(heading)}</a></li>')
    nav = xhtml('Contents', f'<nav epub:type="toc" id="toc"><h1>{title}</h1><ol>{"".join(nav_items)}</ol></nav>')
    opf = ('<?xml version="1.0" encoding="UTF-8"?>'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="en">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:identifier id="book-id">{identifier}</dc:identifier><dc:title>{title}</dc:title><dc:creator>{escape(book["author"])}</dc:creator>'
        f'<dc:language>en</dc:language><dc:source>{escape(source_record["url"])}</dc:source>'
        '<dc:rights>Public-domain source text. Project Gutenberg attribution and licence retained.</dc:rights>'
        f'<meta property="dcterms:modified">{modified}</meta></metadata><manifest>{"".join(manifest_items)}</manifest>'
        f'<spine>{"".join(spine_items)}</spine></package>')
    path = ROOT / f"{book['slug']}.epub"
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        archive.writestr('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        archive.writestr('OEBPS/package.opf', opf, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr('OEBPS/nav.xhtml', nav, compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr('OEBPS/styles.css', 'body{font-family:serif;line-height:1.5;margin:5%;}p{margin:0 0 .8em;}h1{font-size:1.6em;}', compress_type=zipfile.ZIP_DEFLATED)
        for name, markup in pages:
            archive.writestr('OEBPS/' + name, markup, compress_type=zipfile.ZIP_DEFLATED)
    return path


def make_ocr_fixture(manifest):
    source = ROOT / 'alice-in-wonderland.pdf'
    reader = PdfReader(str(source))
    candidates = [i for i in range(1, min(20, len(reader.pages))) if len(reader.pages[i].extract_text().strip()) > 450][:2]
    if len(candidates) != 2:
        raise RuntimeError('Could not identify two text pages for the OCR fixture')
    path = ROOT / 'alice-image-only-ocr-fixture.pdf'
    pdf = canvas.Canvas(str(path))
    pdf.setTitle('Alice in Wonderland, two-page image-only OCR fixture')
    pdf.setAuthor('Lewis Carroll; rasterized test excerpt prepared for Prose & Plunder')
    pdf.setSubject('Image-only local OCR test excerpt. Source pages are recorded in manifest.json.')
    document = pdfium.PdfDocument(str(source))
    rendered = []
    try:
        for number in candidates:
            page = document[number]
            width, height = page.get_size()
            bitmap = page.render(scale=min(1.6, (2_000_000 / (width * height)) ** .5))
            image = bitmap.to_pil()
            pdf.setPageSize((width, height))
            pdf.drawImage(ImageReader(image), 0, 0, width=width, height=height)
            pdf.showPage()
            image_path = REPORTS / f'ocr-fixture-page-{len(rendered)+1}.png'
            image.save(image_path)
            rendered.append({'page': len(rendered)+1, 'sourcePage': number+1, 'pixels': list(image.size), 'render': image_path.relative_to(ROOT).as_posix()})
            image.close()
            bitmap.close()
            page.close()
    finally:
        document.close()
    pdf.save()
    check = PdfReader(str(path))
    assert len(check.pages) == 2 and all(not p.extract_text().strip() for p in check.pages)
    record = {'path': path.name, 'kind': 'image-only-ocr-test-excerpt', 'conversion': True,
        'sourcePath': source.name, 'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'sourcePages': [p+1 for p in candidates],
        'description': 'Two rasterized pages for offline region-OCR testing; not a complete book and not a historical scan.',
        'bytes': path.stat().st_size, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'pages': rendered, 'textLayerCharacters': 0}
    manifest['fixtures'] = [record]
    return record


def main():
    manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
    reports = []
    for book in manifest['books']:
        source_record = next(record for record in book['files'] if record['format'] == 'text-source')
        source = read_text(ROOT / source_record['path'])
        licence = read_text(ROOT / f"sources/{book['slug']}-LICENSE.txt")
        chapters, original_body = units(source)
        for fmt, writer in [('epub', write_epub), ('docx', write_docx)]:
            path = writer(book, chapters, source_record, licence)
            book['files'] = [record for record in book['files'] if record['format'] != fmt]
            book['files'].append(conversion_record(book, fmt, path, source_record))
        reports.append({'slug': book['slug'], 'originalSourceCharacters': len(source), 'bodyCharacters': len(original_body), 'bodyWords': len(original_body.split()), 'sections': len(chapters), 'paragraphs': sum(len(blocks) for _, blocks in chapters), 'licenceRetained': True})
        print(f"Created complete EPUB/DOCX: {book['title']} ({len(chapters)} sections)", flush=True)
    fixture = make_ocr_fixture(manifest)
    manifest['completedAt'] = datetime.now(timezone.utc).isoformat()
    MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    (REPORTS / 'conversion-report.json').write_text(json.dumps({'books': reports, 'fixture': fixture}, indent=2) + '\n', encoding='utf-8')
    print('Saved nine complete book files and one separate two-page OCR fixture.', flush=True)


if __name__ == '__main__':
    if '--fixture-only' in sys.argv:
        manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
        fixture = make_ocr_fixture(manifest)
        MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        report_path = REPORTS / 'conversion-report.json'
        report = json.loads(report_path.read_text(encoding='utf-8'))
        report['fixture'] = fixture
        report_path.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    else:
        main()
