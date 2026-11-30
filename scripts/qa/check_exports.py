"""QA (Task 14): open Nocturne's DOCX/EPUB exports with tools that share no code with the app.
python-docx (DOCX object model), zipfile + xml.etree (well-formedness of every XML part). EPUB is also checked by W3C EPUBCheck separately."""
import sys, zipfile, xml.etree.ElementTree as ET
import docx
docx_path, epub_path = sys.argv[1], sys.argv[2]
for p in (docx_path, epub_path):
    with zipfile.ZipFile(p) as z:
        bad = z.testzip()
        xmls = [n for n in z.namelist() if n.endswith(('.xml', '.rels', '.opf', '.xhtml', '.ncx'))]
        for n in xmls: ET.fromstring(z.read(n))
        print(p.split('\\')[-1], 'zip ok' if bad is None else 'CRC error ' + bad, '|', len(xmls), 'XML parts parse |', 'first entry:', z.namelist()[0])
d = docx.Document(docx_path)
print('DOCX title:', repr(d.core_properties.title), 'author:', repr(d.core_properties.author))
for para in d.paragraphs:
    if not para.text.strip(): continue
    runs = ''.join(('[i]' if r.italic else '') + ('[b]' if r.bold else '') + r.text for r in para.runs)
    print(f'  {para.style.name:14} | {runs}')
with zipfile.ZipFile(epub_path) as z:
    print('EPUB mimetype stored first:', z.infolist()[0].filename == 'mimetype' and z.infolist()[0].compress_type == 0, z.read('mimetype'))
    opf_name = [n for n in z.namelist() if n.endswith('.opf')][0]
    opf = ET.fromstring(z.read(opf_name))
    ns = {'o': 'http://www.idpf.org/2007/opf', 'dc': 'http://purl.org/dc/elements/1.1/'}
    print('EPUB title:', opf.find('.//dc:title', ns).text, '| spine:', [i.get('idref') for i in opf.findall('.//o:itemref', ns)])
    manifest = {i.get('id'): i.get('href') for i in opf.findall('.//o:item', ns)}
    base = opf_name.rsplit('/', 1)[0] + '/' if '/' in opf_name else ''
    for ref in [i.get('idref') for i in opf.findall('.//o:itemref', ns)]:
        x = ET.fromstring(z.read(base + manifest[ref]))
        text = ' '.join(t.strip() for t in x.itertext() if t.strip())
        print('  ', ref, '|', text[:140])
