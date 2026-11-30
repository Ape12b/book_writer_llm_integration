"""QA fixture generator (Task 14). Original text written for this QA pass; NOT part of the app or of the calibration corpus.
Builds three REAL files with tools independent of Nocturne's own code:
  * DOCX with python-docx (headings, emphasis, bullet list, table, inline picture)
  * EPUB 3 by hand with zipfile (checked afterwards with W3C EPUBCheck)
  * PDF with headless Microsoft Edge (a real Chromium print engine, multi-page, outline-less)
Usage: python make_docs.py <outdir> <edge.exe>
"""
import struct, subprocess, sys, zlib, zipfile
from pathlib import Path
import docx
from docx.shared import Inches

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
edge = sys.argv[2]

def png(w, h, rgb):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')

# ---- Document A: DOCX, a guild handbook with deliberately similar passages (similar fees for different licences)
HANDBOOK = [
 ('Membership', 'Every eel-keeper of Lowmarsh pays yearly dues of four marks to the Guild treasurer before the first frost. A member who is late by more than a month loses the right to vote at the autumn assembly but keeps the right to fish.'),
 ('Weir licences', 'A weir licence costs six marks and lasts for seven years. Weirs that have stood for more than fifty years are exempt from the fee because the Guild regards them as part of the marsh itself.'),
 ('Hoop-net licences', 'A hoop-net licence costs three marks and must be renewed every two years. The licence number is burned into the first hoop with an iron brand kept at the Guild hall.'),
 ('Spear licences', 'A spear licence costs nine marks. Spear fishing is allowed only from a punt and only in the shallow reaches below the old sluice, never in the breeding channels.'),
 ('Night fishing', 'Lanterns may burn on the water for no longer than two hours after dusk. After that the fishers must work by the light of the moon or put in to the bank, because glare drives the silver eels into the mud.'),
 ('Smokehouses', 'Every smokehouse must keep a bucket of wet sand beside the door. The Guild inspector visits each smokehouse once a year, usually in the week after the harvest fair, and may close any that burns reed instead of alder.'),
 ('Apprentices', 'An apprentice serves seven years under one master. During the first year the apprentice may only mend nets and carry water; the first eel is handled in the second year.'),
 ('Disputes', 'Quarrels between members are heard by the Reed Court, which sits on the first Thursday of each month in the Guild hall. The court may impose fines but never expulsion; expulsion needs a vote of the whole assembly.'),
 ('Mourning customs', 'When a master dies, every net on the marsh is hung with a strip of undyed linen for nine days and no eels are sold at the market on the day of the funeral.'),
]
d = docx.Document()
d.core_properties.title = "Handbook of the Lowmarsh Eel-Keepers' Guild"; d.core_properties.author = 'QA Fixture Author'
d.add_heading("Handbook of the Lowmarsh Eel-Keepers' Guild", 0)
p = d.add_paragraph('This handbook is an '); r = p.add_run('invented'); r.bold = True; p.add_run(' document written for software testing; it describes no real guild. '); r2 = p.add_run('Rules are listed by topic.'); r2.italic = True
d.add_picture(str(out / 'qa-badge.png') if (out / 'qa-badge.png').exists() else __import__('io').BytesIO(png(120, 60, (60, 90, 160))), width=Inches(1.5))
for title, body in HANDBOOK:
    d.add_heading(title, 1); d.add_paragraph(body)
d.add_heading('Summary of licences', 1)
t = d.add_table(rows=1, cols=3); t.style = 'Table Grid'
for i, h in enumerate(['Licence', 'Cost (marks)', 'Term']): t.rows[0].cells[i].text = h
for row in [('Weir', '6', '7 years'), ('Hoop-net', '3', '2 years'), ('Spear', '9', 'not stated')]:
    c = t.add_row().cells
    for i, v in enumerate(row): c[i].text = v
d.add_heading('Things to bring to the assembly', 1)
for item in ['your dues receipt', 'a lantern with a shutter', 'your apprentice, if any']: d.add_paragraph(item, style='List Bullet')
d.save(out / 'qa-eel-guild-handbook.docx')

# ---- Document B: EPUB 3, a kitchen book on a made-up island
KITCHEN = [
 ('Smoked kelp broth', 'Soak a hand of dried kelp in cold water until it softens, then simmer it very gently with a smoked fish head for one hour. Strain through linen. The broth should taste of the sea at night and be served in warmed cups without salt.'),
 ('Sorrel and goat-cheese tart', 'Line a shallow tin with plain pastry and fill it with chopped sorrel, crumbled goat cheese and three beaten eggs. Bake in a moderate oven for forty minutes until the centre barely trembles.'),
 ('Pickled sea-fennel', 'Pack the young stems tightly into a jar and cover them with warm vinegar sweetened with a spoon of honey. Leave the jar in a cool pantry for three weeks before opening it; the pickle keeps through the winter.'),
 ('Quince leather', 'Cook peeled quinces with a little water until they collapse, press them through a sieve and spread the paste thinly on a baking sheet. Dry it overnight in the lowest oven. Cut into strips and roll each in fine sugar.'),
 ('Wind-dried mackerel', 'Split the mackerel along the back, rub with coarse salt and hang the fish on the north wall of the house where the wind is steady. In dry weather they are ready after four days.'),
 ('Barley bread of the quarry families', 'Mix barley flour with warm ale and let the dough rest by the hearth until it doubles. The loaf is baked on a hot stone and traditionally broken, never cut, at the table.'),
]
def xhtml(title, body):
    return f'<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><meta charset="utf-8"/><title>{title}</title></head><body><h1>{title}</h1>{body}</body></html>'
epub = out / 'qa-marrow-island-kitchen.epub'
with zipfile.ZipFile(epub, 'w') as z:
    z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', compress_type=zipfile.ZIP_DEFLATED)
    items = ''.join(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>' for i in range(len(KITCHEN)))
    spine = ''.join(f'<itemref idref="c{i}"/>' for i in range(len(KITCHEN)))
    z.writestr('OEBPS/content.opf', f'<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:5b0a1c2e-7c1f-4a43-9d51-0e6f2d9a4b11</dc:identifier><dc:title>The Marrow Island Kitchen Book</dc:title><dc:creator>QA Fixture Author</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-24T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>{items}</manifest><spine>{spine}</spine></package>', compress_type=zipfile.ZIP_DEFLATED)
    lis = ''.join(f'<li><a href="c{i}.xhtml">{t}</a></li>' for i, (t, _) in enumerate(KITCHEN))
    z.writestr('OEBPS/nav.xhtml', xhtml('Contents', f'<nav epub:type="toc"><ol>{lis}</ol></nav>'), compress_type=zipfile.ZIP_DEFLATED)
    for i, (t, b) in enumerate(KITCHEN): z.writestr(f'OEBPS/c{i}.xhtml', xhtml(t, f'<p>{b}</p>'), compress_type=zipfile.ZIP_DEFLATED)

# ---- Document C: PDF from headless Edge. One section per page, so passages sit on known pages.
LICHEN = [
 ('Transect one: the north scree', 'On the north scree of Greyfell Ridge we laid a transect of forty paces at 640 metres. Map lichen covered most of the slate; the only orange crust, which we provisionally named ember-wort, grew in a single patch beneath an overhang.'),
 ('Instruments and method', 'Cover was estimated with a wire quadrat of twenty centimetres. A hand lens of ten times magnification was used for identification. Temperatures were read from a pocket thermometer shaded by the observer.'),
 ('Weather during the survey', 'The survey ran from the second to the ninth of May. Mornings were still and cold, rarely above three degrees, and a persistent mist lifted around eleven. Rain fell on only one day.'),
 ('Transect two: the quarry wall', 'The old quarry wall at 410 metres held a richer community: seven species within one quadrat, including a pale green foliose lichen that was absent from the scree. The wall faces south and warms quickly.'),
 ('Notes on the ember-wort', 'Only nine thalli of ember-wort were counted. We took no samples, because the patch is so small that removing even one would risk it. Photographs were taken at fixed distances for later comparison.'),
 ('Recommendations', 'We recommend repeating transect one every second spring and fencing the overhang against walkers. A larger quadrat should be tried on the quarry wall, where the quadrat edge repeatedly cut through large thalli.'),
]
html = '<html><head><meta charset="utf-8"><title>Greyfell Ridge lichen survey field notes</title><style>body{font:12pt Georgia}h1{page-break-before:always;font-size:20pt}h1:first-of-type{page-break-before:avoid}</style></head><body><p><em>Invented field notes written for software testing.</em></p>' + ''.join(f'<h1>{t}</h1><p>{b}</p>' for t, b in LICHEN) + '</body></html>'
(out / 'lichen.html').write_text(html, encoding='utf-8')
subprocess.run([edge, '--headless=new', '--disable-gpu', '--no-pdf-header-footer', f'--print-to-pdf={out / "qa-greyfell-lichen-notes.pdf"}', (out / 'lichen.html').resolve().as_uri()], check=True, timeout=90)
print('built', [p.name for p in out.iterdir()])
