// Turns an uploaded file into plain text with headings the manuscript parser understands.
// Word (.docx) and PDF support load a library on first use (then cached for offline use).

export const ACCEPT = '.txt,.text,.md,.markdown,.fountain,.docx,.pdf,.rtf,.html,.htm,.json,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/rtf,text/html,application/json';

const MAMMOTH_URL = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js';
const PDFJS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const scriptCache = new Map();
function loadScript(src) {
  if (!scriptCache.has(src)) {
    scriptCache.set(src, new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = resolve;
      el.onerror = () => { scriptCache.delete(src); reject(new Error('Could not load the file reader. Check your internet connection and try again.')); };
      document.head.appendChild(el);
    }));
  }
  return scriptCache.get(src);
}

export function extensionOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

export function titleFromFileName(name) {
  return (name || 'Untitled').replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
}

/** Returns { kind: 'text', text } or { kind: 'backup', data }. */
export async function readUpload(file) {
  const ext = extensionOf(file.name);
  const type = file.type || '';

  if (ext === 'json' || type === 'application/json') {
    const data = JSON.parse(await file.text());
    return { kind: 'backup', data };
  }
  if (ext === 'docx' || type.includes('wordprocessingml')) return { kind: 'text', text: await docxToText(file) };
  if (ext === 'pdf' || type === 'application/pdf') return { kind: 'text', text: await pdfToText(file) };
  if (ext === 'doc') throw new Error('Old .doc files aren’t supported. In Word or Pages, save it as .docx (or PDF) and upload that.');
  if (ext === 'pages') throw new Error('Pages files aren’t supported. In Pages choose File › Export To › Word (.docx) and upload that.');
  if (ext === 'rtf' || type.includes('rtf')) return { kind: 'text', text: rtfToText(await decodeText(file)) };
  if (ext === 'html' || ext === 'htm' || type === 'text/html') return { kind: 'text', text: htmlToText(await decodeText(file)) };
  return { kind: 'text', text: await decodeText(file) };
}

async function decodeText(file) {
  const buf = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  // Lots of replacement characters → probably Windows-1252 (common for older .txt manuscripts).
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > 3) {
    try { return new TextDecoder('windows-1252').decode(buf); } catch { /* fall through */ }
  }
  return utf8.replace(/^\uFEFF/, '');
}

/** HTML → text, turning <h1>-<h6> into Markdown headings so chapters are detected. */
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript').forEach((n) => n.remove());
  const blocks = [];
  const BLOCK = new Set(['P', 'DIV', 'LI', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TD', 'SECTION', 'ARTICLE']);
  const walk = (el) => {
    for (const child of el.children) {
      const tag = child.tagName;
      const hasBlockKids = [...child.children].some((c) => BLOCK.has(c.tagName));
      if (/^H[1-6]$/.test(tag)) {
        const t = child.textContent.replace(/\s+/g, ' ').trim();
        if (t) blocks.push('# ' + t);
      } else if (BLOCK.has(tag) && !hasBlockKids) {
        child.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        const t = child.textContent.replace(/[ \t\u00a0]+/g, ' ').trim();
        if (t) blocks.push(t);
      } else {
        walk(child);
      }
    }
  };
  walk(doc.body || doc.documentElement);
  if (!blocks.length) return (doc.body ? doc.body.textContent : '').trim();
  return blocks.join('\n\n');
}

/** Very small RTF → text converter (good enough for manuscripts). */
export function rtfToText(rtf) {
  let s = rtf;
  // Drop font tables, color tables, stylesheets, info and picture groups.
  s = s.replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict|\*)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '');
  s = s.replace(/\\par[d]?\b ?/g, '\n\n').replace(/\\line\b ?/g, '\n').replace(/\\tab\b ?/g, '\t');
  s = s.replace(/\\'([0-9a-f]{2})/gi, (_, h) => new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(h, 16)])));
  s = s.replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode(n < 0 ? 65536 + Number(n) : Number(n)));
  s = s.replace(/\\[a-z]+-?\d* ?/gi, '').replace(/\\([{}\\])/g, '$1').replace(/[{}]/g, '');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

async function docxToText(file) {
  await loadScript(MAMMOTH_URL);
  const result = await globalThis.mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
  return htmlToText(result.value);
}

async function pdfToText(file) {
  await loadScript(PDFJS_URL);
  const pdfjs = globalThis.pdfjsLib;
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    pages.push(pdfPageToText(content.items));
  }
  return pages.join('\n\n');
}

/** Rebuilds lines and paragraphs from PDF text items using their vertical positions. */
function pdfPageToText(items) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (!('str' in it)) continue;
    const y = it.transform[5];
    if (!cur || Math.abs(y - cur.y) > 2) {
      if (cur) lines.push(cur);
      cur = { y, text: '' };
    }
    if (it.str) {
      if (cur.text && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += ' ';
      cur.text += it.str;
    }
    if (it.hasEOL) { lines.push(cur); cur = null; }
  }
  if (cur) lines.push(cur);
  const clean = lines.map((l) => ({ y: l.y, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  if (!clean.length) return '';

  // A gap noticeably bigger than the usual line spacing starts a new paragraph.
  const gaps = [];
  for (let i = 1; i < clean.length; i++) gaps.push(Math.abs(clean[i - 1].y - clean[i].y));
  const sorted = gaps.filter((g) => g > 0).sort((a, b) => a - b);
  const typical = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;

  let out = clean[0].text;
  for (let i = 1; i < clean.length; i++) {
    const gap = Math.abs(clean[i - 1].y - clean[i].y);
    const prev = clean[i - 1].text;
    const newPara = typical && gap > typical * 1.4;
    // Short line ending a sentence, followed by an indented-looking start, also breaks a paragraph.
    const shortEnd = prev.length < 45 && /[.!?"”]$/.test(prev);
    out += (newPara || shortEnd ? '\n\n' : '\n') + clean[i].text;
  }
  return out;
}
