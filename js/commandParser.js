// Turns a recognised utterance into a voice command. Pure JS, unit-tested.
//
// Commands:  { type: 'read', ref } | { type: 'goTo', ref } | { type: 'addNote', text } | { type: 'readNotes', ref } |
//            { type: 'restartSection' | 'pause' | 'resume' | 'stop' | 'repeatSentence' | 'skipParagraph' |
//                    'previousParagraph' | 'startDictation' | 'endDictation' | 'cancelDictation' | 'deleteLastNote' |
//                    'faster' | 'slower' | 'whereAmI' | 'listSections' | 'help' } | { type: 'unknown', text }
// Section refs: { kind: 'current' | 'next' | 'previous' | 'first' | 'last' }
//             | { kind: 'number', n, sectionKind }   // "chapter 3" → n: 3, sectionKind: 'chapter'
//             | { kind: 'title', title }             // "the prologue"; title '*' = everything

import { parsePrefix } from './numberWords.js';

const NOTE_PREFIXES = [
  ['take', 'a', 'note'], ['take', 'note'], ['make', 'a', 'note'], ['make', 'note'],
  ['add', 'a', 'note'], ['add', 'note'], ['new', 'note'], ['note', 'that'], ['note'],
  ['add', 'a', 'comment'], ['add', 'comment'], ['make', 'a', 'comment'], ['leave', 'a', 'comment'],
  ['comment'], ['remember', 'that'], ['write', 'down'], ['jot', 'down'],
];
const START_DICTATION = [
  ['start', 'a', 'note'], ['start', 'note'], ['begin', 'a', 'note'], ['begin', 'note'], ['start', 'dictation'],
  ['start', 'a', 'comment'], ['begin', 'a', 'comment'], ['dictate', 'a', 'note'], ['dictate', 'note'], ['dictate'],
  ['start', 'taking', 'a', 'note'], ['i', 'want', 'to', 'make', 'a', 'note'], ['i', 'have', 'a', 'note'],
];
const READ_VERBS = new Set(['read', 'play', 'start', 'begin', 'narrate', 'listen']);
const GOTO_VERBS = [
  ['go', 'to'], ['jump', 'to'], ['skip', 'to'], ['open'], ['show', 'me'], ['show'], ['turn', 'to'], ['navigate', 'to'], ['take', 'me', 'to'],
];
const SECTION_KINDS = new Set(['chapter', 'section', 'part', 'book', 'act', 'scene']);
const POLITE = new Set(['please', 'can', 'could', 'would', 'will', 'you', 'um', 'uh', 'so', 'and', 'ok', 'okay', 'now']);
export const WAKE_WORDS = ['hey reader', 'ok reader', 'okay reader', 'reader'];

/** First words that suggest a command (used to pause reading as soon as the user starts talking). */
export const COMMAND_LEAD_WORDS = new Set([
  'read', 'play', 'stop', 'pause', 'wait', 'hold', 'resume', 'continue', 'go', 'jump', 'skip',
  'next', 'previous', 'back', 'repeat', 'take', 'make', 'add', 'note', 'comment', 'new',
  'start', 'faster', 'slower', 'slow', 'speed', 'where', 'what', 'list', 'help', 'delete',
  'remove', 'undo', 'open', 'show', 'reader', 'hey', 'ok', 'okay', 'end', 'save', 'cancel',
  'remember', 'write', 'jot', 'restart', 'keep', 'turn', 'leave', 'quiet', 'silence',
]);

// ---- tokenising -----------------------------------------------------------

/** Lower-cases and strips punctuation, keeping inner apostrophes / hyphens ("don't", "twenty-one"). */
export function clean(raw) {
  return raw.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '').replace(/^[-']+|[-']+$/g, '');
}

/** [{ raw, word }] — raw keeps punctuation (for note text), word is cleaned (for matching). */
export function tokens(s) {
  return String(s).replace(/’/g, "'").split(/\s+/).filter(Boolean)
    .map((raw) => ({ raw, word: clean(raw) }))
    .filter((t) => t.word);
}

export function sentenceCase(s) {
  if (!s) return s;
  let r = s.charAt(0).toUpperCase() + s.slice(1);
  if (!/[.!?]$/.test(r)) r += '.';
  return r;
}

const startsWith = (words, prefix) => prefix.length <= words.length && prefix.every((p, i) => words[i] === p);
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const matches = (text, phrases) => phrases.some((p) => text === p || text.startsWith(p + ' '));
function matchesWhole(text, phrases) {
  let t = text;
  for (const suffix of [' please', ' now', ' thanks', ' thank you']) if (t.endsWith(suffix)) t = t.slice(0, -suffix.length);
  return phrases.includes(t);
}

// ---- parser ---------------------------------------------------------------

export function parseCommand(utterance, { requireWakeWord = false } = {}) {
  const toks = tokens(utterance);
  let words = toks.map((t) => t.word);
  let original = toks.map((t) => t.raw);
  const unknown = { type: 'unknown', text: utterance };

  let hadWake = false;
  for (const wake of WAKE_WORDS) {
    const w = wake.split(' ');
    if (startsWith(words, w)) {
      words = words.slice(w.length); original = original.slice(w.length);
      hadWake = true;
      break;
    }
  }
  if (requireWakeWord && !hadWake) return unknown;

  while (words.length && POLITE.has(words[0])) { words.shift(); original.shift(); }
  if (!words.length) return unknown;
  const joined = words.join(' ');

  // Notes first: note text may contain any words.
  const note = parseNoteCommand(words, original);
  if (note) return note;

  if (matches(joined, ['end note', 'end the note', 'save note', 'save the note', 'finish note', 'stop note',
    'done note', 'end dictation', 'stop dictation', "that's all", 'thats all', 'end comment', 'save comment'])) return { type: 'endDictation' };
  if (matches(joined, ['cancel note', 'cancel the note', 'discard note', 'discard the note', 'delete this note',
    'never mind', 'nevermind', 'cancel comment'])) return { type: 'cancelDictation' };
  if (matches(joined, ['delete last note', 'delete the last note', 'remove last note', 'remove the last note',
    'undo note', 'undo last note', 'undo that note', 'delete my last note', 'delete previous note', 'undo the last note'])) return { type: 'deleteLastNote' };

  const readNotes = parseReadNotes(words);
  if (readNotes) return readNotes;

  if (matchesWhole(joined, ['pause', 'pause reading', 'hold on', 'wait', 'hold it', 'wait a second', 'wait a moment', 'one moment', 'pause it'])) return { type: 'pause' };
  if (matchesWhole(joined, ['stop', 'stop reading', 'stop it', 'quiet', 'be quiet', 'silence', 'shut up', "that's enough", 'thats enough', 'enough'])) return { type: 'stop' };
  if (matchesWhole(joined, ['resume', 'continue', 'continue reading', 'keep reading', 'keep going', 'go on', 'carry on',
    'resume reading', 'play', 'read', 'unpause', 'go ahead', 'read on', 'start reading', 'go', 'read from here', 'start'])) return { type: 'resume' };
  if (matchesWhole(joined, ['repeat', 'repeat that', 'say that again', 'again', 'read that again', 'repeat the last sentence',
    'repeat sentence', 'what was that', 'come again', 'repeat the sentence', 'one more time'])) return { type: 'repeatSentence' };
  if (matchesWhole(joined, ['skip', 'skip paragraph', 'skip this paragraph', 'next paragraph', 'skip ahead', 'skip this'])) return { type: 'skipParagraph' };
  if (matchesWhole(joined, ['back', 'go back', 'previous paragraph', 'back up', 'last paragraph', 'go back a paragraph', 'back a paragraph'])) return { type: 'previousParagraph' };
  if (matchesWhole(joined, ['start over', 'restart', 'restart chapter', 'restart section', 'restart the chapter', 'restart the section',
    'read from the beginning', 'read from the start', 'start from the beginning', 'from the top', 'read from the top', 'start from the top',
    'go to the beginning', 'back to the beginning', 'start this chapter again', 'read this chapter', 'read this section',
    'read the chapter again', 'read the whole chapter'])) return { type: 'restartSection' };

  if (matches(joined, ['faster', 'speed up', 'read faster', 'go faster', 'quicker', 'talk faster', 'increase speed'])) return { type: 'faster' };
  if (matches(joined, ['slower', 'slow down', 'read slower', 'go slower', 'more slowly', 'talk slower', 'decrease speed'])) return { type: 'slower' };

  if (matches(joined, ['where am i', 'what chapter is this', 'which chapter is this', 'what section is this', 'which section is this',
    'what chapter am i in', 'what section am i in', 'what are we reading', 'what am i reading'])) return { type: 'whereAmI' };
  if (matches(joined, ['list chapters', 'list the chapters', 'list sections', 'list the sections', 'what chapters are there',
    'how many chapters', 'table of contents', 'read the contents', 'list all chapters', 'what are the chapters'])) return { type: 'listSections' };
  if (matches(joined, ['help', 'what can i say', 'what can you do', 'commands', 'list commands', 'voice commands'])) return { type: 'help' };

  const bare = parseBareNavigation(words);
  if (bare) return { type: 'read', ref: bare };

  for (const verb of GOTO_VERBS) {
    if (startsWith(words, verb)) {
      const ref = parseSectionRef(words.slice(verb.length), original.slice(verb.length));
      if (ref) return { type: 'goTo', ref };
    }
  }

  if (READ_VERBS.has(words[0])) {
    let rest = words.slice(1);
    let restO = original.slice(1);
    while (rest.length && ['reading', 'me', 'out', 'aloud', 'to', 'from', 'at', 'with', 'us'].includes(rest[0])) { rest.shift(); restO.shift(); }
    const ref = parseSectionRef(rest, restO);
    if (ref) return { type: 'read', ref };
  }
  return unknown;
}

function parseNoteCommand(words, original) {
  for (const p of START_DICTATION) if (eq(words, p)) return { type: 'startDictation' };
  if (words[0] === 'notes') return null;

  for (const prefix of NOTE_PREFIXES) {
    if (!startsWith(words, prefix)) continue;
    let body = original.slice(prefix.length);
    while (body.length > 1 && ['that', 'saying', 'says', 'colon', 'here', 'to', 'say', ''].includes(clean(body[0]))) body.shift();
    const text = body.join(' ').replace(/^[\s:,;\-—]+|[\s:,;\-—]+$/g, '');
    if (!text) return { type: 'startDictation' };
    return { type: 'addNote', text: sentenceCase(text) };
  }
  return null;
}

function parseReadNotes(words) {
  const joined = words.join(' ');
  const triggers = ['read my notes', 'read the notes', 'read notes', 'read back my notes', 'read back the notes', 'read me my notes',
    'what are my notes', 'what notes do i have', 'read my comments', 'read the comments', 'read comments',
    'what did i note', 'play my notes', 'list my notes', 'list notes', 'show my notes', 'show notes', 'review my notes', 'review notes',
    'read all notes', 'read all my notes', 'read all the notes'];
  const trigger = triggers.find((t) => joined === t || joined.startsWith(t + ' '));
  if (!trigger) return null;
  let rest = words.slice(trigger.split(' ').length);
  while (rest.length && ['for', 'on', 'in', 'from', 'about', 'of'].includes(rest[0])) rest.shift();
  if (trigger.startsWith('read all')) return { type: 'readNotes', ref: { kind: 'title', title: '*' } };
  if (!rest.length) return { type: 'readNotes', ref: { kind: 'current' } };
  if (['everything', 'all', 'all chapters', 'the whole book', 'everywhere'].includes(rest.join(' '))) {
    return { type: 'readNotes', ref: { kind: 'title', title: '*' } };
  }
  return { type: 'readNotes', ref: parseSectionRef(rest, rest) || { kind: 'current' } };
}

function parseBareNavigation(words) {
  let w = words.slice();
  while (w.length && ['the', 'read', 'play'].includes(w[0])) w.shift();
  if (eq(w, ['next'])) return { kind: 'next' };
  if (eq(w, ['previous'])) return { kind: 'previous' };
  if (w.length !== 2 || !(SECTION_KINDS.has(w[1]) || w[1] === 'one')) return null;
  switch (w[0]) {
    case 'next': case 'following': return { kind: 'next' };
    case 'previous': case 'prior': case 'last': case 'preceding':
      return w[0] === 'last' && words.includes('the') ? { kind: 'last' } : { kind: 'previous' };
    case 'first': return { kind: 'first' };
    case 'final': return { kind: 'last' };
    default: return null;
  }
}

/** "chapter three", "the third chapter", "part II", "the next chapter", "the chapter called The Storm", "the prologue". */
export function parseSectionRef(words, original) {
  let w = words.slice();
  let o = original.slice();
  while (w.length && ['the', 'a', 'an', 'of', 'this', 'that'].includes(w[0])) {
    if ((w[0] === 'this' || w[0] === 'that') && (w.length === 1 || (w.length === 2 && SECTION_KINDS.has(w[1])))) return { kind: 'current' };
    w.shift(); o.shift();
  }
  if (!w.length) return null;

  if (w.length <= 2 && (w.length === 1 || SECTION_KINDS.has(w[1]) || w[1] === 'one')) {
    switch (w[0]) {
      case 'next': case 'following': return { kind: 'next' };
      case 'previous': case 'prior': case 'preceding': return { kind: 'previous' };
      case 'first': case 'opening': return { kind: 'first' };
      case 'last': case 'final': return { kind: 'last' };
      case 'current': case 'same': return { kind: 'current' };
      default: break;
    }
  }

  if (SECTION_KINDS.has(w[0])) {
    const kind = w[0];
    const rest = w.slice(1);
    const restO = o.slice(1);
    const r = parsePrefix(rest, { allowRoman: true });
    if (r && (r.consumed === rest.length || r.consumed + 1 >= rest.length)) return { kind: 'number', n: r.value, sectionKind: kind };
    const t = parseTitled(rest, restO);
    if (t) return { kind: 'title', title: t };
    if (!rest.length) return { kind: 'current' };
    return { kind: 'title', title: restO.join(' ') };
  }

  const r = parsePrefix(w, { strict: true });
  if (r) {
    const after = w.slice(r.consumed);
    if (!after.length) return { kind: 'number', n: r.value, sectionKind: null };
    if (after.length === 1 && SECTION_KINDS.has(after[0])) return { kind: 'number', n: r.value, sectionKind: after[0] };
    if (eq(after, ['one'])) return { kind: 'number', n: r.value, sectionKind: null };
  }

  const t = parseTitled(w, o);
  if (t) return { kind: 'title', title: t };

  const title = o.join(' ').replace(/[.?!,]+$/, '');
  return title ? { kind: 'title', title } : null;
}

function parseTitled(words, original) {
  if (words.length > 1 && ['called', 'titled', 'named', 'entitled', 'about'].includes(words[0])) {
    return original.slice(1).join(' ').replace(/[.?!,]+$/, '');
  }
  return null;
}

// ---- resolving refs against a manuscript --------------------------------------

function normalizeTitle(s) {
  return tokens(s).map((t) => t.word).filter((w) => !['the', 'a', 'an', 'chapter', 'section', 'part'].includes(w)).join(' ');
}

export function resolveNumber(n, sectionKind, sections) {
  const numbered = sections.map((s, i) => ({ s, i })).filter(({ s }) => s.number === n);
  const byKind = sectionKind && numbered.find(({ s }) => s.kind === sectionKind);
  if (byKind) return byKind.i;
  const chapter = numbered.find(({ s }) => s.kind === 'chapter');
  if (chapter) return chapter.i;
  if (numbered.length) return numbered[0].i;
  return n - 1 >= 0 && n - 1 < sections.length ? n - 1 : null;
}

export function resolveTitle(query, sections) {
  const q = normalizeTitle(query);
  if (!q) return null;
  const qWords = new Set(q.split(' '));
  let best = null;
  sections.forEach((s, i) => {
    const t = normalizeTitle(s.title);
    let score;
    if (t === q) score = 100;
    else if (t.endsWith(q) || t.startsWith(q)) score = 85;
    else if (t.includes(q)) score = 75;
    else {
      const tWords = new Set(t.split(' '));
      let overlap = 0;
      qWords.forEach((w) => { if (tWords.has(w)) overlap++; });
      score = (overlap / Math.max(qWords.size, 1)) * 60;
    }
    if (score > (best ? best.score : 0)) best = { i, score };
  });
  return best && best.score >= 30 ? best.i : null;
}

export function resolveRef(ref, sections, currentIndex) {
  const count = sections.length;
  switch (ref.kind) {
    case 'current': return currentIndex;
    case 'next': return currentIndex + 1 < count ? currentIndex + 1 : null;
    case 'previous': return currentIndex > 0 ? currentIndex - 1 : null;
    case 'first': return count ? 0 : null;
    case 'last': return count ? count - 1 : null;
    case 'number': return resolveNumber(ref.n, ref.sectionKind, sections);
    case 'title': return resolveTitle(ref.title, sections);
    default: return null;
  }
}

export function describeRef(ref) {
  switch (ref.kind) {
    case 'number': return `${cap(ref.sectionKind || 'section')} ${ref.n}`;
    case 'title': return `“${ref.title}”`;
    case 'next': return 'a next section';
    case 'previous': return 'a previous section';
    default: return 'that section';
  }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
