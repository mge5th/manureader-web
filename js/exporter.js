// Downloads: Word documents (manuscript with notes as real Word comments, or notes only),
// Markdown notes, and a full JSON backup. No libraries: .docx is a zip of XML, built here.

import { sentenceRanges } from './manuscriptParser.js';

// ---- notes helpers ----

export function notesBySection(m) {
  return m.sections.map((section) => ({
    section,
    notes: m.notes
      .filter((n) => n.sectionId === section.id)
      .sort((a, b) => ((a.paragraph ?? -1) - (b.paragraph ?? -1)) || ((a.start ?? 0) - (b.start ?? 0)) || (a.createdAt - b.createdAt)),
  })).filter((g) => g.notes.length);
}

const fmtDate = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function safeFileName(s) {
  return (s || 'manuscript').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'manuscript';
}

// ---- Markdown ----

export function notesMarkdown(m) {
  let out = `# Notes — ${m.title}\n\n`;
  const groups = notesBySection(m);
  if (!groups.length) return out + '_No notes yet._\n';
  for (const { section, notes } of groups) {
    out += `## ${section.title}\n\n`;
    for (const n of notes) {
      if (n.quote) out += `> ${n.quote}\n\n`;
      const meta = [n.paragraph != null ? `¶${n.paragraph + 1}` : null, fmtDate(n.createdAt), n.source === 'voice' ? 'voice' : null].filter(Boolean).join(' · ');
      out += `- ${n.body}  \n  _${meta}_\n\n`;
    }
  }
  return out;
}

// ---- Backup ----

export function backupJSON(library) {
  return JSON.stringify({ app: 'ManuReader', version: 1, exportedAt: new Date().toISOString(), manuscripts: library }, null, 2);
}

/** Validates a backup file's contents and returns its manuscripts. */
export function parseBackup(data) {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.manuscripts) ? data.manuscripts : null;
  if (!list) throw new Error('That file isn’t a ManuReader backup.');
  return list.filter((m) => m && m.id && Array.isArray(m.sections)).map((m) => ({ notes: [], ...m }));
}

// ---- DOCX ----

const xmlEsc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // strip characters that are illegal in XML 1.0
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const run = (text, rPr = '') => text ? `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>` : '';
const para = (inner, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;

/** A paragraph whose text carries Word comments over [start,end) ranges. */
function commentedParagraph(text, ranges) {
  // ranges: [{ id, start, end }]
  const cuts = new Set([0, text.length]);
  ranges.forEach((r) => { cuts.add(r.start); cuts.add(r.end); });
  const points = [...cuts].sort((a, b) => a - b);
  let xml = '';
  for (let i = 0; i < points.length; i++) {
    const at = points[i];
    // close comments ending here
    ranges.filter((r) => r.end === at).forEach((r) => {
      xml += `<w:commentRangeEnd w:id="${r.id}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${r.id}"/></w:r>`;
    });
    ranges.filter((r) => r.start === at).forEach((r) => { xml += `<w:commentRangeStart w:id="${r.id}"/>`; });
    if (i + 1 < points.length) xml += run(text.slice(at, points[i + 1]));
  }
  return `<w:p>${xml}</w:p>`;
}

function commentXml(id, note, author) {
  const date = new Date(note.createdAt || Date.now()).toISOString().replace(/\.\d+Z$/, 'Z');
  const lines = String(note.body).split(/\n+/);
  const ps = lines.map((l, i) => `<w:p>${i === 0 ? '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' : ''}${run(l)}</w:p>`).join('');
  return `<w:comment w:id="${id}" w:author="${xmlEsc(author)}" w:date="${date}" w:initials="${xmlEsc(initials(author))}">${ps}</w:comment>`;
}

const initials = (name) => name.split(/\s+/).map((w) => w[0] || '').join('').slice(0, 3).toUpperCase() || 'MR';

/** Where in the paragraph a note applies: its saved range, its quoted sentence, or the whole paragraph. */
function rangeForNote(note, text) {
  if (note.start != null && note.end != null && note.end > note.start && note.end <= text.length) return { start: note.start, end: note.end };
  if (note.quote) {
    const i = text.indexOf(note.quote);
    if (i >= 0) return { start: i, end: i + note.quote.length };
  }
  const first = sentenceRanges(text)[0];
  return first ? { start: 0, end: text.length } : { start: 0, end: text.length };
}

/** Manuscript text with every note attached as a Word comment on the passage it's about. */
export function manuscriptDocx(m, { author = 'ManuReader' } = {}) {
  let body = para(run(m.title), 'Title');
  const comments = [];
  let nextId = 0;

  for (const section of m.sections) {
    const notes = m.notes.filter((n) => n.sectionId === section.id);
    const generalNotes = notes.filter((n) => n.paragraph == null || n.paragraph >= section.paragraphs.length);
    // Section heading carries notes that aren't tied to a paragraph.
    if (generalNotes.length) {
      const ranges = generalNotes.map((n) => {
        const id = nextId++;
        comments.push(commentXml(id, n, author));
        return { id, start: 0, end: section.title.length };
      });
      body += commentedParagraph(section.title, ranges).replace('<w:p>', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>');
    } else {
      body += para(run(section.title), 'Heading1');
    }
    section.paragraphs.forEach((text, pi) => {
      const pNotes = notes.filter((n) => n.paragraph === pi);
      if (!pNotes.length) { body += para(run(text)); return; }
      const ranges = pNotes.map((n) => {
        const id = nextId++;
        comments.push(commentXml(id, n, author));
        return { id, ...rangeForNote(n, text) };
      });
      body += commentedParagraph(text, ranges);
    });
  }
  return buildDocx(body, comments);
}

/** Just the notes, grouped by section, as a Word document. */
export function notesDocx(m) {
  let body = para(run(`Notes — ${m.title}`), 'Title');
  const groups = notesBySection(m);
  if (!groups.length) body += para(run('No notes yet.'));
  for (const { section, notes } of groups) {
    body += para(run(section.title), 'Heading1');
    for (const n of notes) {
      if (n.quote) body += para(run(n.quote, '<w:i/><w:color w:val="666666"/>'), 'Quote');
      body += para(run(n.body));
      const meta = [n.paragraph != null ? `¶${n.paragraph + 1}` : null, fmtDate(n.createdAt)].filter(Boolean).join(' · ');
      body += para(run(meta, '<w:sz w:val="18"/><w:color w:val="888888"/>'));
    }
  }
  return buildDocx(body, []);
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W_NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Georgia" w:cs="Georgia"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="360"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="480" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="360"/><w:spacing w:after="60"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
</w:styles>`;

function buildDocx(bodyXml, comments) {
  const hasComments = comments.length > 0;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
${hasComments ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ''}
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${hasComments ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' : ''}</Relationships>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>${bodyXml}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', STYLES],
  ];
  if (hasComments) {
    files.push(['word/comments.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments ${W_NS}>${comments.join('')}</w:comments>`]);
  }
  return new Blob([zip(files)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// ---- minimal ZIP writer (stored, no compression) ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  for (const [name, content] of entries) {
    const nameBytes = enc.encode(name);
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);       // version needed
    local.setUint16(6, 0x0800, true);   // UTF-8 names
    local.setUint16(8, 0, true);        // stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((n, a) => n + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);

  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const total = all.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of all) { out.set(a, pos); pos += a.length; }
  return out;
}

// ---- delivering a file to the user ----

/** Saves a file: Share sheet on phones (→ “Save to Files”, Mail, etc.), normal download elsewhere. */
export async function deliverFile(blob, fileName) {
  const isTouch = globalThis.matchMedia && matchMedia('(pointer: coarse)').matches;
  if (isTouch && navigator.canShare) {
    try {
      const file = new File([blob], fileName, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: fileName });
        return 'shared';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
      // fall back to a download
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}
