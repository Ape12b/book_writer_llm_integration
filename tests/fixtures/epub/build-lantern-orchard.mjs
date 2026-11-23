// Builds tests/fixtures/epub/the-lantern-orchard.epub, an ORIGINAL test book written for Nocturne.
// Run from the repository root:  node tests/fixtures/epub/build-lantern-orchard.mjs
// Text, markup, stylesheet and both pictures are created by this script (the pictures are drawn with plain arithmetic),
// so no third-party material is involved. See README.md in this folder for the license note.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

// ---- minimal ZIP writer (stored mimetype first, everything else deflated) ---------------------------------------------
function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.store ? 0 : 8;
    const body = method === 0 ? raw : deflateRawSync(raw, { level: 9 });
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    parts.push(local, name, body);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

// ---- PNG writer ------------------------------------------------------------------------------------------------------
function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const mix = (a, b, t) => Math.round(a + (b - a) * t);
/** Night sky fading from indigo to teal, with a grid of warm lantern glows. */
function orchardPixel(w, h, rows, cols) {
  return (x, y) => {
    const t = y / h;
    let r = mix(26, 22, t), g = mix(20, 90, t), b = mix(70, 96, t);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = ((col + 0.5) / cols) * w + (row % 2 ? w / cols / 2 : 0) * 0.5;
        const cy = ((row + 0.5) / rows) * h * 0.8 + h * 0.08;
        const d = Math.hypot(x - cx, y - cy);
        const glow = Math.max(0, 1 - d / (Math.min(w / cols, h / rows) * 0.42));
        if (glow > 0) { const k = glow * glow; r = Math.min(255, r + Math.round(230 * k)); g = Math.min(255, g + Math.round(170 * k)); b = Math.min(255, b + Math.round(60 * k)); }
      }
    }
    return [r, g, b];
  };
}

// ---- text ------------------------------------------------------------------------------------------------------------
const NS = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en"';
const page = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html ${NS}>
<head>
<meta charset="utf-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="css/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;

const ch1 = page('Chapter One: The Gate Beneath the Trees', `<section epub:type="chapter">
<h1>Chapter One: The Gate Beneath the Trees</h1>
<p class="first">Wren Aldous came to the orchard at the end of autumn, when the last of the lanterns had been picked and the trees stood bare and patient in the dusk. The gate was iron, older than the road that led to it, and it opened without a sound.</p>
<p>Nobody had told her what the work would be. The letter said only that the orchard needed a keeper, that the cottage by the gate was hers for as long as she wanted it, and that she should bring warm clothes. She had brought two coats, a kettle, and a notebook with a green cover that she had not yet written in.</p>
<p>The first night she walked the rows with a borrowed lamp. The trees were not tall, but they were crooked in the way of things that have been listened to for a long time. On each branch hung a small cage of copper wire, and in each cage sat a stub of darkness that was not quite an absence of light. It was more like light that had been folded and put away.</p>
<figure><img src="images/orchard.png" alt="A night orchard with warm lantern glows in rows" width="480" height="300"/><figcaption>The orchard on the first night, as Wren drew it.</figcaption></figure>
<p>In the morning she met the previous keeper, an old man named Oskar Fenn who was leaving on the noon cart. He did not shake her hand. He pointed at the trees and said, "They are not lamps. People call them lamps because nobody has a better word. Each one holds an evening somebody gave away."</p>
<p>"Gave away?" said Wren.</p>
<p>"An evening they did not want. A grief that came at dusk, a quarrel at the kitchen table, an hour of waiting for a letter that never arrived. They leave it with the orchard, and the orchard keeps it, and one day the evening ripens into light." He lifted his cap and settled it again. "That is all I will say. The rest is in the rules. There are not many of them, but you will want to read the third one twice.<a href="#note1" id="ref1" epub:type="noteref">1</a>"</p>
<h2 id="second-gate">The Second Gate</h2>
<p>There was a second gate at the far end of the orchard, wooden and low, and Oskar had told her not to open it before spring. She did not mean to disobey. But on the ninth night the wind came down from the hills carrying the smell of woodsmoke and rain, and the gate swung a hand's width, and Wren saw what grew on the other side.</p>
<p>It was not an orchard. It was a single tree, and it was very large, and its branches were hung with lanterns the size of church bells. They were all lit. They burned with a steady gold that made the frost on the grass look like scattered coins. She stood there until her fingers ached with cold, and then she closed the gate with great care and wrote the first line in her notebook: <em>Some evenings are too large to give away.</em></p>
<p>She read the rules again that night, by the stove, with the kettle ticking as it cooled. The third rule was the one Oskar meant. It said that a keeper may borrow the light of any lantern for one evening, but must never borrow the same lantern twice, and must never, under any circumstances, carry a borrowed light across the threshold of the second gate. The rule did not say why. It read like something written by a person who had once learned the reason and did not care to describe it. You can read more about <a href="ch03.xhtml#lamp-rule">the lamp rule</a> later in this book, or look up lantern keeping in <a href="https://example.org/lanterns">a field guide</a> if you prefer.</p>
<p>By the end of the first month she knew the names of the trees, though the trees had never offered them. She called the crooked one by the well Marrow, and the two that leaned together Sisters, and the one that always dropped a single copper cage in the first snow she called Penny. She talked to them while she worked. She told them about the town she had left, about the bakery with the broken sign, and about her brother who wrote every season and never said anything that mattered. The trees did not answer, but the lanterns brightened a little when she spoke, and she decided that was a kind of conversation.</p>
<p>Winter went by in a long blue breath. Wren learned to trim the wire cages, to oil the hinges of the gate, and to read the color of a lantern the way a baker reads the crust of bread. Green meant an evening of waiting. Amber meant a quarrel that had ended well. Violet, which she saw only twice, meant grief, and she left those alone.</p>
<aside id="note1" epub:type="footnote"><p class="note"><a href="#ref1">1.</a> Oskar numbered the rules with chalk on the cottage wall. By the time Wren arrived the chalk had faded, and she copied them out in her notebook, one under another, in her best handwriting.</p></aside>
</section>`);

const ch2 = page('Chapter Two: Counting Lanterns', `<section epub:type="chapter">
<h1>Chapter Two: Counting Lanterns</h1>
<p class="first">Spring arrived on a Tuesday, which Wren thought was an odd day for it. The frost went out of the ground between one breath and the next, and every tree in the orchard leaned a little toward the sun, as if somebody had called them by name.</p>
<p>She spent the morning counting. It was the first job in the keeper's list, and the list was pinned inside the cottage door in Oskar's cramped hand:</p>
<ul>
<li>Count the lanterns on every tree, and write the count in the book.</li>
<li>Oil the gate hinges, <em>both</em> gates.</li>
<li>Do not argue with the weather; it is older than you.</li>
<li>Trim dead wire, never living wire.</li>
</ul>
<p>The count, when she had finished, came to three hundred and twelve, which was eleven fewer than the number in Oskar's book. She went back and counted again. Three hundred and twelve. She walked the rows a third time and stopped at a tree she had not named yet, a thin one near the wall, and found a small copper cage hanging empty on its lowest branch. Inside the cage someone had left a folded slip of paper.</p>
<blockquote><p>If you are reading this, then you have counted correctly and the book is wrong. Eleven evenings were taken before you came. I am sorry. I should have said.</p></blockquote>
<p>It was not signed. Wren turned it over twice, and then she copied the message into her notebook beneath the rules, and drew a small box around it, and wrote beside the box: <em>ask Oskar</em>. She did not know where Oskar had gone. She suspected he had not wanted to be found.</p>
<table>
<caption>The orchard in numbers, first spring</caption>
<thead><tr><th>Row</th><th>Trees</th><th>Lanterns</th></tr></thead>
<tbody>
<tr><td>North</td><td>9</td><td>104</td></tr>
<tr><td>Middle</td><td>8</td><td>121</td></tr>
<tr><td>South</td><td>7</td><td>87</td></tr>
</tbody>
</table>
<p>That evening she sat on the cottage step and watched the light go out of the sky in layers, first gold, then rose, then a deep blue that the lanterns answered one by one. She had made a small poem from the counting, the sort of thing that only works when nobody is listening:</p>
<pre class="verse">Three hundred twelve and one for luck,
a paper slip, a copper cage;
the evening is a thing you pluck
and keep, and read at every age.</pre>
<p>The wind brought the smell of rain, and she went inside before it began.</p>
</section>`);

const ch3 = page('Chapter Three: The Lamp Rule', `<section epub:type="chapter">
<h1>Chapter Three: The Lamp Rule</h1>
<p class="first">There is a particular kind of quiet that belongs to a house when someone has just made a decision. Wren had it in the cottage that morning. The kettle was off, the stove was low, and the notebook lay open at the page where she had copied the rules.</p>
<p>She had decided to borrow a lantern. Not from the second gate, never from there, but from the north row, where the oldest trees stood and the light was the color of strong tea. Oskar's third rule allowed it. The rule did not forbid curiosity. It forbade only repetition and trespass, and she had no wish for either.</p>
<h2 id="lamp-rule">The Lamp Rule</h2>
<p>The rule, in full, as she had copied it: <em>A keeper may borrow the light of one lantern for one evening. She may not borrow the same lantern twice. She may not carry a borrowed light past the second gate. If a lantern goes out in her hands she must return it to its tree before dawn, and tell the orchard she is sorry.</em></p>
<p>The last sentence puzzled her most. How does one tell an orchard anything? She decided that the plain way was best, and on the evening she chose, she carried the lantern out of its cage with both hands, said "Thank you," in a voice smaller than she had planned, and walked back to the cottage with the glow held in front of her like a bowl of warm water.</p>
<p>Inside, the light did a strange thing. It did not fill the room the way a lamp does. It remembered the room. The walls took on the faint outline of a kitchen she had never seen, a long table, a window with a blue curtain, and a woman at the table with her hands around a cup, looking at the door as though someone were about to come through it.</p>
<p>It was somebody's evening, of course. Somebody's hour of waiting. Wren sat with it until the stove burned down, and she did not write anything in the notebook, because there was nothing to add. At dawn she carried the lantern back and hung it in its cage, and said she was sorry, though she was not sure what for. A breath of warm air moved along the row, and every lantern on that tree brightened and settled.</p>
<p>She did not borrow another. Not that year.</p>
<p>The long afternoons came. Visitors began to appear at the iron gate, a few at a time, carrying small paper parcels and the faces of people who had rehearsed something on the road. She learned to take the parcels without asking what they held. She learned to hang the new cages on the youngest trees. She learned, slowly, the difference between keeping a thing and hoarding it, and wrote the difference in her notebook on a page that she later tore out and put in her pocket.</p>
<p>Near the end of summer a girl of about nine came alone. She had walked eleven miles. She stood at the gate with her hands behind her back and asked whether it was true that the orchard could hold a bad evening, and when Wren said yes, the girl handed over a single grey button and asked whether that was enough.</p>
<p>"It is enough," said Wren. She hung the button in a cage on a tree near the cottage, where she could see it from the window, and by the next evening it had begun, very faintly, to glow.</p>
</section>`);

const ch4 = page('Epilogue: What the Keeper Kept', `<section epub:type="epilogue">
<h1>Epilogue: What the Keeper Kept</h1>
<p class="first">Years later, when somebody asked Wren what the orchard was for, she said it was for the evenings people could not carry. She said it was a place to put things down. She did not mention the second gate, which she had opened at last, and walked through, and found only a single tree and a bench beneath it, and a lantern the size of a church bell lit for her alone.</p>
<p>She sat on the bench for a long time. Then she opened the green notebook to the last page, wrote <em>the end of the rules</em>, and went home to put the kettle on.</p>
</section>`);

const cover = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html ${NS}>
<head><meta charset="utf-8"/><title>Cover</title></head>
<body>
<div class="cover"><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="0 0 600 900" width="100%" height="100%" preserveAspectRatio="xMidYMid meet"><image width="600" height="900" xlink:href="images/cover.png"/></svg></div>
</body>
</html>
`;

const css = `/* Original stylesheet for the Nocturne test book. The font, colour and background rules are typical of real books;
   the reader must ignore them in favour of the reader's own settings. */
body { font-family: "Palatino Linotype", Palatino, serif; color: #222222; background-color: #f5efe0; margin: 5%; }
p { text-indent: 1.4em; margin: 0; line-height: 1.3; font-size: 12pt; }
p.first { text-indent: 0; }
p.note { font-style: italic; text-indent: 0; font-size: 80%; }
h1 { text-align: center; font-weight: bold; margin: 2em 0 1em 0; color: #5a2d82; }
h2 { font-style: italic; margin-top: 1.6em; }
pre.verse { font-style: italic; margin: 1em 2em; white-space: pre-wrap; }
blockquote { margin: 1em 2em; }
table { border-collapse: collapse; margin: 1em auto; }
th, td { padding: 0.2em 0.8em; }
figure { text-align: center; margin: 1.2em 0; }
.cover { text-align: center; }
@font-face { font-family: Papyrus; src: url("fonts/missing.otf"); }
@import url("https://example.org/remote.css");
`;

const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html ${NS}>
<head><meta charset="utf-8"/><title>Contents</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>Contents</h1>
<ol>
<li><a href="cover.xhtml">Cover</a></li>
<li><span>Part One: Keeping</span>
<ol>
<li><a href="ch01.xhtml">Chapter One: The Gate Beneath the Trees</a>
<ol><li><a href="ch01.xhtml#second-gate">The Second Gate</a></li></ol></li>
<li><a href="ch02.xhtml">Chapter Two: Counting Lanterns</a></li>
</ol></li>
<li><span>Part Two: Borrowing</span>
<ol>
<li><a href="ch03.xhtml">Chapter Three: The Lamp Rule</a>
<ol><li><a href="ch03.xhtml#lamp-rule">The Lamp Rule</a></li></ol></li>
<li><a href="ch04.xhtml">Epilogue: What the Keeper Kept</a></li>
</ol></li>
</ol>
</nav>
</body>
</html>
`;

const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="urn:uuid:7f0c6a52-3b1e-4c60-9a0e-5d6c2b7e9a11"/></head>
<docTitle><text>The Lantern Orchard</text></docTitle>
<navMap>
<navPoint id="n0" playOrder="1"><navLabel><text>Cover</text></navLabel><content src="cover.xhtml"/></navPoint>
<navPoint id="n1" playOrder="2"><navLabel><text>Chapter One: The Gate Beneath the Trees</text></navLabel><content src="ch01.xhtml"/>
<navPoint id="n1a" playOrder="3"><navLabel><text>The Second Gate</text></navLabel><content src="ch01.xhtml#second-gate"/></navPoint></navPoint>
<navPoint id="n2" playOrder="4"><navLabel><text>Chapter Two: Counting Lanterns</text></navLabel><content src="ch02.xhtml"/></navPoint>
<navPoint id="n3" playOrder="5"><navLabel><text>Chapter Three: The Lamp Rule</text></navLabel><content src="ch03.xhtml"/></navPoint>
<navPoint id="n4" playOrder="6"><navLabel><text>Epilogue: What the Keeper Kept</text></navLabel><content src="ch04.xhtml"/></navPoint>
</navMap>
</ncx>
`;

const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">urn:uuid:7f0c6a52-3b1e-4c60-9a0e-5d6c2b7e9a11</dc:identifier>
<dc:title>The Lantern Orchard</dc:title>
<dc:creator>Nocturne Test Fixtures</dc:creator>
<dc:language>en</dc:language>
<dc:publisher>Nocturne</dc:publisher>
<dc:rights>Original test material for Nocturne, released under the repository license (MIT).</dc:rights>
<meta property="dcterms:modified">2026-11-21T00:00:00Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="css/book.css" media-type="text/css"/>
<item id="cover-image" href="images/cover.png" media-type="image/png" properties="cover-image"/>
<item id="orchard-image" href="images/orchard.png" media-type="image/png"/>
<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml" properties="svg"/>
<item id="ch01" href="ch01.xhtml" media-type="application/xhtml+xml"/>
<item id="ch02" href="ch02.xhtml" media-type="application/xhtml+xml"/>
<item id="ch03" href="ch03.xhtml" media-type="application/xhtml+xml"/>
<item id="ch04" href="ch04.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine toc="ncx">
<itemref idref="cover" linear="yes"/>
<itemref idref="ch01"/>
<itemref idref="ch02"/>
<itemref idref="ch03"/>
<itemref idref="ch04"/>
</spine>
</package>
`;

const entries = [
  { name: 'mimetype', data: 'application/epub+zip', store: true },
  { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n' },
  { name: 'OEBPS/content.opf', data: opf },
  { name: 'OEBPS/nav.xhtml', data: nav },
  { name: 'OEBPS/toc.ncx', data: ncx },
  { name: 'OEBPS/css/book.css', data: css },
  { name: 'OEBPS/cover.xhtml', data: cover },
  { name: 'OEBPS/ch01.xhtml', data: ch1 },
  { name: 'OEBPS/ch02.xhtml', data: ch2 },
  { name: 'OEBPS/ch03.xhtml', data: ch3 },
  { name: 'OEBPS/ch04.xhtml', data: ch4 },
  { name: 'OEBPS/images/cover.png', data: png(300, 450, orchardPixel(300, 450, 5, 3)) },
  { name: 'OEBPS/images/orchard.png', data: png(480, 300, orchardPixel(480, 300, 3, 6)) }
];

const out = fileURLToPath(new URL('./the-lantern-orchard.epub', import.meta.url));
writeFileSync(out, zip(entries));
console.log('wrote', out);
