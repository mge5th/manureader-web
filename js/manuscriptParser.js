// Splits raw manuscript text into chapters / sections and paragraphs.
//
// Recognised headings (each on its own line):
//   • Markdown: "# Title", "## Title", "### Title"
//   • "Chapter 1", "CHAPTER ONE", "Chapter IV: The Storm", "Part Two", "Section 3", "Book I"
//   • Prologue, Epilogue, Preface, Foreword, Introduction, Interlude, Afterword, Appendix, …
//   • A bare number or roman numeral on its own line ("12", "XII", "12.")
// A short title line directly under "Chapter N" is folded in: "Chapter 1: The Beginning".
// With no headings at all, the text is chunked into evenly sized sections.

import { parsePrefix, roman } from './numberWords.js';

export const FALLBACK_PARAGRAPHS_PER_SECTION = 12;

const NAMED_SECTIONS = [
  'prologue', 'epilogue', 'preface', 'foreword', 'introduction', 'interlude',
  'afterword', 'appendix', 'acknowledgments', 'acknowledgements', 'dedication',
  'contents', 'table of contents', "author's note", 'authors note', 'conclusion',
];
const NUMBERED_KINDS = ['chapter', 'part', 'section', 'book', 'act', 'scene'];

export function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function stripMarkdown(s) {
  return s
    .replace(/^[#>\s]+/, '')
    .replace(/(\*\*|__|\*|_)(.+?)\1/g, '$2')
    .trim();
}

function stripInlineMarkdown(s) {
  return s
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])/g, '$1$2');
}

function cleanParagraph(s) {
  let t = s;
  // De-hyphenate words broken across lines by PDF extraction: "manu- script" → "manuscript"
  t = t.replace(/(\p{L})- (\p{Ll})/gu, '$1$2');
  t = t.replace(/\s*(\.\s?){4,}\s*/g, ' … ');
  t = t.replace(/\s{2,}/g, ' ');
  t = stripInlineMarkdown(t);
  return t.trim();
}

function tidyTitle(s) {
  let t = s.trim().replace(/[.:]+$/, '');
  // Title-case shouty headings: "CHAPTER ONE" → "Chapter One" (keeping roman numerals upper case).
  if (t === t.toUpperCase() && !/[a-z]/.test(t)) {
    t = t.split(' ').map((w) => {
      if (w.length > 1 && roman(w) != null) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
  }
  return t;
}

/** Returns { title, kind, number } or null. */
const TOC_LEADER = /(\.{3,}|…{2,}|(\s\.){3,}|\t)\s*\d+\s*$/;

export function detectHeading(line, previousLineBlank) {
  if (line.length > 90) return null;
  if (TOC_LEADER.test(line)) return null;

  const md = line.match(/^#{1,3}\s+(.*)$/);
  if (md) {
    const title = md[1].trim();
    if (!title) return null;
    const inner = detectHeading(title, true) || { title: stripMarkdown(title), kind: null, number: null };
    return { ...inner, title: stripMarkdown(title) };
  }

  const plain = stripMarkdown(line);
  const lower = plain.toLowerCase();
  const words = lower.split(/[\s:.—–]+/).filter(Boolean);

  if (words.length >= 2 && NUMBERED_KINDS.includes(words[0])) {
    const rest = words.slice(1);
    const n = parsePrefix(rest, { allowRoman: true });
    if (n) {
      const remainder = rest.slice(n.consumed);
      const looksLikeSentence = remainder.length > 10 || plain.endsWith(',');
      if (!looksLikeSentence) return { title: tidyTitle(plain), kind: words[0], number: n.value };
    }
  }

  for (const name of NAMED_SECTIONS) {
    if (lower === name || lower.startsWith(name + ':') || lower.startsWith(name + ' -') || lower.startsWith(name + ' —')) {
      return { title: tidyTitle(plain), kind: name, number: null };
    }
  }

  if (previousLineBlank) {
    const token = lower.replace(/^[.\s]+|[.\s]+$/g, '');
    if (/^\d+$/.test(token)) {
      const n = parseInt(token, 10);
      if (n > 0 && n < 500) return { title: `Chapter ${n}`, kind: 'chapter', number: n };
    }
    if (token.length >= 1 && token.length <= 7 && token !== 'i') {
      const r = roman(token);
      if (r != null) return { title: `Chapter ${token.toUpperCase()}`, kind: 'chapter', number: r };
    }
  }
  return null;
}

function isBareHeading(h) {
  const words = h.title.toLowerCase().split(/[\s.:]+/).filter(Boolean);
  return words.length <= 3 && h.kind && NUMBERED_KINDS.includes(h.kind) && h.number != null;
}

function isLikelySubtitle(line) {
  const plain = stripMarkdown(line);
  if (plain.length > 60 || plain.split(' ').length > 10 || !plain) return false;
  return !'.,;!?"”'.includes(plain[plain.length - 1]);
}

function chunk(paragraphs) {
  const out = [];
  for (let i = 0; i < paragraphs.length; i += FALLBACK_PARAGRAPHS_PER_SECTION) {
    const idx = out.length + 1;
    out.push({ id: uid(), title: `Section ${idx}`, kind: 'section', number: idx, paragraphs: paragraphs.slice(i, i + FALLBACK_PARAGRAPHS_PER_SECTION) });
  }
  return out;
}

const bodyWords = (sec) => sec.paragraphs.reduce((n, p) => n + wordCount(p), 0);
const TOC_MAX_WORDS = 15;

function sectionKey(sec) {
  if (sec.kind && NUMBERED_KINDS.includes(sec.kind) && sec.number != null) return `${sec.kind}#${sec.number}`;
  return sec.title.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+\d+\s*$/, '').replace(/\s+/g, ' ').trim();
}

/**
 * A contents page shows up as a run of headings with (almost) no text under them, whose titles
 * appear again later with real text. Those headings are folded into a single "Contents" section
 * so they aren't treated as chapters.
 */
export function foldContents(sections) {
  const n = sections.length;
  const tiny = sections.map((s) => bodyWords(s) <= TOC_MAX_WORDS);
  const keys = sections.map(sectionKey);
  const isContentsTitle = (s) => s.kind === 'contents' || s.kind === 'table of contents';

  // Entry i belongs to a contents page if the same chapter appears again later with real text.
  const toc = sections.map((s, i) => tiny[i] && !isContentsTitle(s)
    && sections.some((t, j) => j > i && keys[j] === keys[i] && !tiny[j]));

  // Also: three or more consecutive empty headings right after a "Contents" heading, or before
  // most of the text, are a contents page even if the titles are worded a little differently.
  const empty = sections.map((s) => s.paragraphs.length === 0);
  for (let i = 0; i < n; i++) {
    if (!empty[i] || isContentsTitle(sections[i])) continue;
    let j = i;
    while (j < n && empty[j] && !isContentsTitle(sections[j])) j++;
    const afterContents = i > 0 && isContentsTitle(sections[i - 1]) && bodyWords(sections[i - 1]) <= TOC_MAX_WORDS;
    const textFollows = sections.slice(j).some((s, k) => !tiny[j + k]);
    if (textFollows && (j - i >= 3 || afterContents)) for (let k = i; k < j; k++) toc[k] = true;
    i = j;
  }
  if (!toc.some(Boolean)) return sections;

  const out = [];
  for (let i = 0; i < n; i++) {
    if (!toc[i]) { out.push(sections[i]); continue; }
    const entry = [sections[i].title, ...sections[i].paragraphs];
    const prev = out[out.length - 1];
    if (prev && (prev.folded || (isContentsTitle(prev) && bodyWords(prev) <= 400))) {
      prev.paragraphs.push(...entry);
      prev.folded = true;
    } else {
      out.push({ id: uid(), title: 'Contents', kind: 'contents', number: null, paragraphs: entry, folded: true });
    }
  }
  out.forEach((s) => { delete s.folded; });
  return out;
}

export function parseManuscript(text, title) {
  const normalized = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/\u2028/g, '\n')
    .replace(/\u2029/g, '\n\n')
    .replace(/\f/g, '\n\n')
    .replace(/\u00a0/g, ' ');
  const lines = normalized.split('\n');
  const isBlank = (l) => l.trim() === '';

  // Paragraphs separated by blank lines? If not, every line is a paragraph.
  const blankCount = lines.filter(isBlank).length;
  const usesBlankLines = blankCount >= Math.max(2, Math.floor(lines.length / 20));

  const sections = [];
  let heading = null;
  let paragraphs = [];
  let buffer = [];
  let foundHeading = false;

  const flushParagraph = () => {
    const joined = buffer.map((l) => l.trim()).filter(Boolean).join(' ');
    buffer = [];
    const cleaned = cleanParagraph(joined);
    if (cleaned) paragraphs.push(cleaned);
  };
  const flushSection = () => {
    flushParagraph();
    if (heading) {
      sections.push({ id: uid(), title: heading.title, kind: heading.kind ?? null, number: heading.number ?? null, paragraphs });
    } else if (paragraphs.length) {
      sections.push({ id: uid(), title: 'Opening', kind: null, number: null, paragraphs });
    }
    paragraphs = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { flushParagraph(); continue; }

    const prevBlank = i === 0 || isBlank(lines[i - 1]);
    const h = detectHeading(line, prevBlank || !usesBlankLines);
    if (h) {
      foundHeading = true;
      flushSection();
      if (isBareHeading(h)) {
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j]) && j - i <= 2) j++;
        if (j < lines.length) {
          const next = lines[j].trim();
          if (isLikelySubtitle(next) && !detectHeading(next, true)) {
            h.title += ': ' + stripMarkdown(next);
            i = j;
          }
        }
      }
      heading = h;
      continue;
    }

    buffer.push(line);
    if (!usesBlankLines) flushParagraph();
  }
  flushSection();

  let result = foundHeading ? foldContents(sections) : chunk(sections.flatMap((s) => s.paragraphs));
  result = result.filter((s) => s.paragraphs.length || s.title);
  if (!result.length) result = [{ id: uid(), title: 'Section 1', kind: 'section', number: 1, paragraphs: [] }];

  const now = Date.now();
  return {
    id: uid(),
    title: title || 'Untitled',
    sections: result,
    notes: [],
    createdAt: now,
    updatedAt: now,
    lastSection: 0,
    lastParagraph: 0,
  };
}

// ---- Sentences ----------------------------------------------------------

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter(undefined, { granularity: 'sentence' })
  : null;

/** Sentence ranges within a paragraph: [{ start, end }] (UTF-16 offsets, end exclusive, trailing space trimmed). */
export function sentenceRanges(text) {
  const ranges = [];
  if (segmenter) {
    for (const seg of segmenter.segment(text)) {
      const trimmed = seg.segment.replace(/\s+$/, '');
      if (trimmed.trim()) ranges.push({ start: seg.index, end: seg.index + trimmed.length });
    }
  } else {
    const re = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g;
    let m;
    while ((m = re.exec(text)) && m[0]) {
      const trimmed = m[0].replace(/\s+$/, '');
      if (trimmed.trim()) ranges.push({ start: m.index, end: m.index + trimmed.length });
    }
  }
  if (!ranges.length && text.trim()) ranges.push({ start: 0, end: text.length });
  return ranges;
}

export function wordCount(s) {
  const m = String(s).match(/\S+/g);
  return m ? m.length : 0;
}

export function sectionWordCount(section) {
  return section.paragraphs.reduce((n, p) => n + wordCount(p), 0);
}
