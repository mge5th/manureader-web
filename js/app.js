import { parseManuscript, sectionWordCount, uid, foldContents } from './manuscriptParser.js';
import { parseCommand, resolveRef, describeRef, tokens, sentenceCase, COMMAND_LEAD_WORDS } from './commandParser.js';
import { Reader, speechSupported, listVoices, onVoicesChanged, voiceLabel, voiceTier } from './speech.js';
import { Listener, recognitionSupported } from './listener.js';
import { loadAll, saveManuscript, deleteManuscript, requestPersistence, loadSettings, saveSettings } from './storage.js';
import { ACCEPT, readUpload, titleFromFileName } from './importer.js';
import { manuscriptDocx, notesDocx, notesMarkdown, backupJSON, parseBackup, deliverFile, safeFileName } from './exporter.js';
import { icon } from './icons.js';
import { SAMPLE_TEXT, SAMPLE_TITLE } from './sample.js';

// ============================================================================
// State
// ============================================================================

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const state = {
  library: [],
  m: null,                 // open manuscript
  sectionIndex: 0,
  selectedParagraph: null,
  selection: null,         // { p, start, end, quote } from a text selection
  renderedCurrent: null,   // paragraph currently drawn with highlights
  handsFree: false,
  dictating: false,
  draft: '',
  dictationAutoFinish: false,
  dictationOwnsListener: false,
  resumeAfterCommand: false,
  pendingAnchor: null,     // where the reader was when the user started a command
  partial: '',
  lastHeard: '',
  lastCmd: '',
  voiceBroken: false,      // recognition failed with a permission/service error → use the keyboard instead
  settings: loadSettings(),
};

const section = () => state.m.sections[state.sectionIndex];

const reader = new Reader({
  onPosition: () => drawPosition(),
  onState: (s) => { renderControls(); keepAwake(s === 'speaking' || state.handsFree); },
  onSectionEnd: () => sectionFinished(),
  onParagraph: (p) => { if (state.m) { state.m.lastParagraph = p; saveSoon(); } },
});
reader.rate = state.settings.rate;
reader.voiceURI = state.settings.voiceURI;

const listener = new Listener({
  onPartial: (t) => { state.partial = t; renderBanners(); },
  onSpeechStart: (t) => userStartedSpeaking(t),
  onUtterance: (t) => handleUtterance(t),
  onEnd: ({ heard }) => { if (!heard) resumeIfNeeded(); renderControls(); renderBanners(); },
  onError: (msg, code) => voiceError(msg, code),
  onState: () => { renderControls(); renderBanners(); },
});

// ============================================================================
// Persistence
// ============================================================================

let saveTimer = null;
function saveSoon() {
  if (!state.m) return;
  const m = state.m;
  m.updatedAt = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveManuscript(m).catch((e) => toast('Couldn’t save: ' + e.message, 5000)), 350);
}
function saveNow() {
  clearTimeout(saveTimer);
  if (state.m) saveManuscript(state.m).catch(() => {});
}

// ============================================================================
// Routing (#/ = library, #/doc/<id> = reader)
// ============================================================================

function route() {
  const m = /^#\/doc\/(.+)$/.exec(location.hash);
  const doc = m && state.library.find((x) => x.id === decodeURIComponent(m[1]));
  if (doc) openManuscript(doc); else showLibrary();
}

function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}

// ============================================================================
// Library
// ============================================================================

function showLibrary() {
  if (state.m) {
    saveNow();
    reader.stop();
    listener.stop();
    state.handsFree = false;
    state.dictating = false;
    keepAwake(false);
  }
  state.m = null;
  document.body.classList.remove('reading');
  $('readerView').hidden = true;
  $('controls').hidden = true;
  $('libraryView').hidden = false;
  hideActionPop();
  renderTopbar();
  renderLibrary();
  renderBanners();
  document.title = 'ManuReader';
}

function renderLibrary() {
  const list = $('docList');
  const docs = [...state.library].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  list.innerHTML = docs.map((m) => {
    const words = m.sections.reduce((n, s) => n + sectionWordCount(s), 0);
    const last = m.sections[m.lastSection];
    const started = (m.lastSection || 0) > 0 || (m.lastParagraph || 0) > 0;
    return `<li class="doc">
      <button class="doc-open" data-open="${esc(m.id)}">
        <span class="doc-cover">${icon('book', 20)}</span>
        <span class="doc-info">
          <span class="doc-title" style="display:block">${esc(m.title)}</span>
          <span class="doc-meta" style="display:block">${plural(m.sections.length, 'section')} · ${plural(m.notes.length, 'note')} · ${words.toLocaleString()} words</span>
          ${started && last ? `<span class="doc-last" style="display:block">Continue: ${esc(last.title)}</span>` : ''}
        </span>
      </button>
      <button class="doc-more" data-more="${esc(m.id)}" aria-label="More options for ${esc(m.title)}">${icon('more')}</button>
    </li>`;
  }).join('');
}

function openDocMenu(m) {
  openSheet(m.title, `
    <ul class="menu">
      ${menuItem('open', 'book', 'Open', '')}
      ${menuItem('docx', 'word', 'Download with comments (.docx)', 'The manuscript with your notes as Word comments')}
      ${menuItem('notesmd', 'markdown', 'Download notes (.md)', '')}
      ${menuItem('rename', 'edit', 'Rename', '')}
      <li class="menu-sep"></li>
      ${menuItem('delete', 'trash', 'Delete', 'Removes the document and its notes from this device', 'danger')}
    </ul>`, (body) => {
    body.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (!a) return;
      if (a === 'open') { closeSheet(); go('#/doc/' + encodeURIComponent(m.id)); }
      if (a === 'docx') { closeSheet(); await download(manuscriptDocx(m), `${safeFileName(m.title)} (with comments).docx`); }
      if (a === 'notesmd') { closeSheet(); await download(new Blob([notesMarkdown(m)], { type: 'text/markdown' }), `${safeFileName(m.title)} – notes.md`); }
      if (a === 'rename') {
        const name = prompt('Rename document', m.title);
        if (name && name.trim()) { m.title = name.trim(); m.updatedAt = Date.now(); await saveManuscript(m); closeSheet(); renderLibrary(); }
      }
      if (a === 'delete') {
        if (!window.confirm(`Delete “${m.title}” and its ${plural(m.notes.length, 'note')}? This can’t be undone.`)) return;
        await deleteManuscript(m.id);
        state.library = state.library.filter((x) => x.id !== m.id);
        closeSheet();
        renderLibrary();
        toast('Deleted');
      }
    });
  });
}

// ============================================================================
// Uploads
// ============================================================================

async function handleFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  let opened = null;
  let added = 0;
  for (const file of files) {
    toast(`Reading “${file.name}”…`, 20000);
    try {
      const result = await readUpload(file);
      if (result.kind === 'backup') {
        const n = await restoreBackup(result.data);
        toast(`Restored ${plural(n, 'document')} from backup`);
        continue;
      }
      if (!result.text.trim()) throw new Error('That file doesn’t contain any text.');
      const m = parseManuscript(result.text, titleFromFileName(file.name));
      m.sourceName = file.name;
      await saveManuscript(m);
      state.library.unshift(m);
      added++;
      opened = m;
    } catch (e) {
      console.error(e);
      toast(`Couldn’t open “${file.name}”: ${e.message}`, 7000);
      return;
    }
  }
  renderLibrary();
  if (added === 1 && opened) {
    toast(`Found ${plural(opened.sections.length, 'section')} in “${opened.title}”`);
    go('#/doc/' + encodeURIComponent(opened.id));
  } else if (added > 1) {
    toast(`Added ${added} documents`);
  }
}

async function restoreBackup(data) {
  const list = parseBackup(data);
  let n = 0;
  for (const m of list) {
    const existing = state.library.find((x) => x.id === m.id);
    if (existing && (existing.updatedAt || 0) > (m.updatedAt || 0)) continue; // keep the newer copy
    await saveManuscript(m);
    state.library = state.library.filter((x) => x.id !== m.id);
    state.library.unshift(m);
    n++;
  }
  renderLibrary();
  return n;
}

function pickFiles() {
  $('fileInput').click();
}

function openPaste() {
  openSheet('Paste text', `
    <label class="field"><span>Title</span><input type="text" id="pasteTitle" placeholder="Untitled manuscript"></label>
    <label class="field"><span>Text</span><textarea id="pasteText" style="min-height:240px" placeholder="Paste your manuscript here…"></textarea></label>
    <p class="hint">Start each chapter with a heading line such as “Chapter 1”, “Prologue” or “# The Storm”.</p>
    <div class="form-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="pasteAdd">Add</button></div>`, (body) => {
    body.querySelector('#pasteAdd').onclick = async () => {
      const text = body.querySelector('#pasteText').value;
      if (!text.trim()) { toast('Paste some text first'); return; }
      const m = parseManuscript(text, body.querySelector('#pasteTitle').value.trim() || 'Untitled');
      await saveManuscript(m);
      state.library.unshift(m);
      closeSheet();
      go('#/doc/' + encodeURIComponent(m.id));
    };
  });
}

async function addSample() {
  const m = parseManuscript(SAMPLE_TEXT, SAMPLE_TITLE);
  await saveManuscript(m);
  state.library.unshift(m);
  go('#/doc/' + encodeURIComponent(m.id));
}

// ============================================================================
// Reader view
// ============================================================================

function openManuscript(m) {
  if (state.m && state.m.id !== m.id) { reader.stop(); saveNow(); }
  const same = state.m && state.m.id === m.id;
  state.m = m;
  document.body.classList.add('reading');
  $('libraryView').hidden = true;
  $('readerView').hidden = false;
  $('controls').hidden = false;
  document.title = `${m.title} · ManuReader`;
  if (!same) {
    const idx = Math.min(Math.max(0, m.lastSection || 0), m.sections.length - 1);
    selectSection(idx, { keepParagraph: true });
  } else {
    renderTopbar();
  }
  renderControls();
}

function selectSection(i, { read = false, announce = false, keepParagraph = false } = {}) {
  const m = state.m;
  if (!m || i < 0 || i >= m.sections.length) return;
  reader.stop();
  state.sectionIndex = i;
  reader.load(m.sections[i].paragraphs);
  state.selectedParagraph = keepParagraph && m.lastSection === i && m.lastParagraph > 0 ? m.lastParagraph : null;
  state.renderedCurrent = null;
  if (!keepParagraph) m.lastParagraph = 0;
  m.lastSection = i;
  saveSoon();
  hideActionPop();
  renderTopbar();
  renderSection();
  renderControls();
  if (state.selectedParagraph != null) {
    requestAnimationFrame(() => paraEl(state.selectedParagraph)?.scrollIntoView({ block: 'center' }));
  } else {
    window.scrollTo({ top: 0 });
  }
  if (read) readFrom(0, announce);
}

function readFrom(p, announceTitle = false) {
  if (!speechSupported) { toast('This browser can’t read aloud. Try Safari on iPhone, or Chrome / Edge on a computer.', 6000); return; }
  const sec = section();
  if (!sec.paragraphs.length) { say(`${sec.title} has no text.`); return; }
  const start = Math.min(Math.max(0, p), sec.paragraphs.length - 1);
  state.selectedParagraph = null;
  hideActionPop();
  if (announceTitle) {
    reader.stop();
    reader.announce(sec.title).then(() => { if (state.m && section() === sec) reader.play(start); });
  } else {
    reader.play(start);
  }
  renderSelected();
}

function togglePlay() {
  if (reader.state === 'speaking') reader.pause();
  else if (reader.state === 'paused') reader.resume();
  else readFrom(state.selectedParagraph ?? reader.p ?? 0);
}

function sectionFinished() {
  const m = state.m;
  if (!m) return;
  if (state.settings.autoAdvance && state.sectionIndex + 1 < m.sections.length) {
    selectSection(state.sectionIndex + 1, { read: true, announce: true });
  } else if (state.sectionIndex + 1 >= m.sections.length) {
    say('That’s the end of the manuscript.');
  }
}

// ---- drawing the text ----

const paraEl = (i) => document.querySelector(`.para[data-p="${i}"]`);

function renderSection() {
  const sec = section();
  const m = state.m;
  const notesHere = m.notes.filter((n) => n.sectionId === sec.id);
  const head = `<header class="section-head">
      <div class="kicker">${state.sectionIndex + 1} of ${m.sections.length}</div>
      <h2>${esc(sec.title)}</h2>
      ${notesHere.length ? `<button class="sec-notes" data-sec-notes>${icon('comment', 16)} ${plural(notesHere.length, 'note')} on this section</button>` : ''}
    </header>`;
  const body = sec.paragraphs.length
    ? sec.paragraphs.map((_, i) => `<div class="para" data-p="${i}">${paraInner(i)}</div>`).join('')
    : '<p class="empty-section">This section has no text.</p>';
  const prev = m.sections[state.sectionIndex - 1];
  const next = m.sections[state.sectionIndex + 1];
  const foot = `<nav class="section-foot">
      ${prev ? `<button data-goto="${state.sectionIndex - 1}">${icon('back', 18)}<span>${esc(prev.title)}</span></button>` : '<span></span>'}
      ${next ? `<button data-goto="${state.sectionIndex + 1}"><span>${esc(next.title)}</span>${icon('back', 18, 'flip')}</button>` : ''}
    </nav>`;
  $('text').innerHTML = head + body + foot;
  $('text').querySelectorAll('.flip').forEach((el) => { el.style.transform = 'scaleX(-1)'; });
  state.renderedCurrent = null;
  drawPosition();
  renderSelected();
}

function noteRange(note, text) {
  if (note.start != null && note.end != null && note.end > note.start && note.end <= text.length) return [note.start, note.end];
  if (note.quote) {
    const i = text.indexOf(note.quote);
    if (i >= 0) return [i, i + note.quote.length];
  }
  return null;
}

function notesForParagraph(i) {
  const sec = section();
  return state.m.notes.filter((n) => n.sectionId === sec.id && n.paragraph === i);
}

function paraInner(i) {
  const text = section().paragraphs[i];
  const notes = notesForParagraph(i);
  const pos = reader.position && reader.position.p === i && reader.paragraphs === section().paragraphs ? reader.position : null;
  const sent = pos ? (reader.sentences[i] || [])[pos.s] : null;
  const word = pos && pos.word;
  const noted = notes.map((n) => noteRange(n, text)).filter(Boolean);

  const cuts = new Set([0, text.length]);
  if (sent) { cuts.add(sent.start); cuts.add(sent.end); }
  if (word) { cuts.add(word.start); cuts.add(word.end); }
  noted.forEach(([a, b]) => { cuts.add(a); cuts.add(b); });
  const points = [...cuts].filter((x) => x >= 0 && x <= text.length).sort((a, b) => a - b);

  let html = '';
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1];
    if (a === b) continue;
    const cls = [];
    if (word && a >= word.start && b <= word.end) cls.push('word');
    else if (sent && a >= sent.start && b <= sent.end) cls.push('sent');
    if (noted.some(([x, y]) => a >= x && b <= y)) cls.push('noted');
    const t = esc(text.slice(a, b));
    html += cls.length ? `<span class="seg ${cls.join(' ')}">${t}</span>` : t;
  }
  const badge = notes.length
    ? `<button class="para-badge" data-badge="${i}" aria-label="${plural(notes.length, 'note')}">${icon('comment', 16)}${notes.length > 1 ? notes.length : ''}</button>`
    : '';
  return `<p>${html}</p>${badge}`;
}

function redrawParagraph(i) {
  const el = paraEl(i);
  if (el) el.innerHTML = paraInner(i);
}

let lastScrolledPara = null;
function drawPosition() {
  if (!state.m) return;
  const pos = reader.position;
  const cur = pos && reader.paragraphs === section().paragraphs ? pos.p : null;
  if (state.renderedCurrent != null && state.renderedCurrent !== cur) {
    const old = paraEl(state.renderedCurrent);
    if (old) { old.classList.remove('current'); old.innerHTML = paraInner(state.renderedCurrent); }
  }
  if (cur != null) {
    const el = paraEl(cur);
    if (el) {
      el.classList.add('current');
      el.innerHTML = paraInner(cur);
      if (reader.state === 'speaking' && lastScrolledPara !== cur) {
        lastScrolledPara = cur;
        const r = el.getBoundingClientRect();
        const vh = window.innerHeight;
        if (r.top < 70 || r.bottom > vh - 200) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }
  state.renderedCurrent = cur;
  // Keep the sentence on screen within long paragraphs.
  const w = document.querySelector('.para.current .seg.sent, .para.current .seg.word');
  if (w && reader.state === 'speaking') {
    const r = w.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 190 || r.top < 60) w.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function renderSelected() {
  document.querySelectorAll('.para.selected').forEach((el) => el.classList.remove('selected'));
  if (state.selectedParagraph != null) paraEl(state.selectedParagraph)?.classList.add('selected');
}

// ---- paragraph taps & text selection ----

function onTextClick(e) {
  const badge = e.target.closest('[data-badge]');
  if (badge) { openNotes({ paragraph: Number(badge.dataset.badge) }); return; }
  if (e.target.closest('[data-sec-notes]')) { openNotes({ scope: 'section' }); return; }
  const gotoBtn = e.target.closest('[data-goto]');
  if (gotoBtn) { selectSection(Number(gotoBtn.dataset.goto), { read: reader.state === 'speaking' }); return; }
  const el = e.target.closest('.para');
  if (!el) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && el.contains(sel.anchorNode)) return; // selection handles it
  const i = Number(el.dataset.p);
  if (state.selectedParagraph === i && !$('actionPop').hidden) {
    state.selectedParagraph = null;
    hideActionPop();
  } else {
    state.selectedParagraph = i;
    state.selection = null;
    showParagraphActions(i, el);
  }
  renderSelected();
}

function showParagraphActions(i, el) {
  const n = notesForParagraph(i).length;
  showActionPop(el.getBoundingClientRect(), [
    ['read', 'play', 'Read from here'],
    ['comment', 'commentPlus', 'Comment'],
    ...(n ? [['notes', 'comment', `Notes (${n})`]] : []),
  ], (act) => {
    if (act === 'read') readFrom(i);
    if (act === 'comment') openNoteEditor({ anchor: { sectionIndex: state.sectionIndex, p: i } });
    if (act === 'notes') openNotes({ paragraph: i });
  });
}

let selTimer = null;
function onSelectionChange() {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    if (!state.m || !$('sheet').hidden) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      if (state.selection) { state.selection = null; hideActionPop(); }
      return;
    }
    const range = sel.getRangeAt(0);
    const pa = range.startContainer.parentElement?.closest('.para');
    const pb = range.endContainer.parentElement?.closest('.para');
    if (!pa || pa !== pb) return;
    const p = Number(pa.dataset.p);
    const pEl = pa.querySelector('p');
    const start = offsetIn(pEl, range.startContainer, range.startOffset);
    const end = offsetIn(pEl, range.endContainer, range.endOffset);
    if (start == null || end == null || end <= start) return;
    const text = section().paragraphs[p];
    state.selection = { p, start, end, quote: text.slice(start, end).trim() };
    showActionPop(range.getBoundingClientRect(), [
      ['comment', 'commentPlus', 'Comment on selection'],
      ['read', 'play', 'Read from here'],
    ], (act) => {
      const s = state.selection;
      if (!s) return;
      window.getSelection()?.removeAllRanges();
      if (act === 'comment') openNoteEditor({ anchor: { sectionIndex: state.sectionIndex, p: s.p, start: s.start, end: s.end, quote: s.quote } });
      if (act === 'read') {
        const si = Math.max(0, (reader.sentences[s.p] || []).findIndex((r) => s.start < r.end));
        reader.play(s.p, si);
      }
      state.selection = null;
    });
  }, 300);
}

function offsetIn(root, node, offset) {
  if (!root.contains(node)) return null;
  const r = document.createRange();
  r.setStart(root, 0);
  try { r.setEnd(node, offset); } catch { return null; }
  return r.toString().length;
}

function showActionPop(rect, actions, onAct) {
  const pop = $('actionPop');
  pop.innerHTML = actions.map(([a, ic, label]) => `<button data-a="${a}">${icon(ic, 18)}${esc(label)}</button>`).join('');
  pop.hidden = false;
  pop.onclick = (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    hideActionPop();
    onAct(a);
  };
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let top = rect.top - h - 10;
  if (top < 64) top = Math.min(rect.bottom + 10, window.innerHeight - h - 200);
  const left = Math.min(Math.max(10, rect.left + rect.width / 2 - w / 2), window.innerWidth - w - 10);
  pop.style.top = `${Math.max(64, top)}px`;
  pop.style.left = `${left}px`;
}

function hideActionPop() { $('actionPop').hidden = true; }

// ============================================================================
// Notes
// ============================================================================

function anchorFromReader() {
  const pos = reader.position;
  if (!pos || reader.paragraphs !== section().paragraphs) return null;
  const r = (reader.sentences[pos.p] || [])[pos.s];
  const text = section().paragraphs[pos.p];
  return { sectionIndex: state.sectionIndex, p: pos.p, start: r?.start, end: r?.end, quote: r ? text.slice(r.start, r.end) : null };
}

function captureAnchor() {
  if (state.pendingAnchor) return;
  state.pendingAnchor = anchorFromReader()
    || (state.selectedParagraph != null ? { sectionIndex: state.sectionIndex, p: state.selectedParagraph } : null);
}

function addNote(body, source, anchor) {
  const m = state.m;
  const a = anchor || state.pendingAnchor || anchorFromReader()
    || (state.selectedParagraph != null ? { sectionIndex: state.sectionIndex, p: state.selectedParagraph } : { sectionIndex: state.sectionIndex });
  const sec = m.sections[a.sectionIndex ?? state.sectionIndex];
  const now = Date.now();
  const note = {
    id: uid(),
    sectionId: sec.id,
    paragraph: a.p ?? null,
    start: a.start ?? null,
    end: a.end ?? null,
    quote: a.quote ?? null,
    body,
    source,
    createdAt: now,
    updatedAt: now,
  };
  m.notes.push(note);
  state.pendingAnchor = null;
  saveSoon();
  afterNotesChanged(note.paragraph, sec.id);
  return note;
}

function afterNotesChanged(paragraph, sectionId) {
  renderTopbar();
  if (!state.m) return;
  if (sectionId && sectionId !== section().id) return;
  if (paragraph != null) {
    redrawParagraph(paragraph);
    if (state.renderedCurrent === paragraph) paraEl(paragraph)?.classList.add('current');
  }
  // refresh the "N notes on this section" line
  const head = document.querySelector('.section-head');
  if (head) {
    const tmp = document.createElement('div');
    const n = state.m.notes.filter((x) => x.sectionId === section().id).length;
    tmp.innerHTML = n ? `<button class="sec-notes" data-sec-notes>${icon('comment', 16)} ${plural(n, 'note')} on this section</button>` : '';
    head.querySelector('[data-sec-notes]')?.remove();
    if (tmp.firstChild) head.appendChild(tmp.firstChild);
  }
}

function deleteNote(note) {
  state.m.notes = state.m.notes.filter((n) => n.id !== note.id);
  saveSoon();
  afterNotesChanged(note.paragraph, note.sectionId);
}

const sectionTitleOf = (note) => state.m.sections.find((s) => s.id === note.sectionId)?.title || 'this section';

function openNoteEditor({ note = null, anchor = null } = {}) {
  const m = state.m;
  const wasReading = reader.state === 'speaking';
  if (wasReading) reader.pause();
  const a = anchor || (note ? null : anchorFromReader() || { sectionIndex: state.sectionIndex, p: state.selectedParagraph });
  const quote = note ? note.quote : a?.quote || (a?.p != null ? truncate(m.sections[a.sectionIndex].paragraphs[a.p], 220) : null);
  const secIdx = note ? m.sections.findIndex((s) => s.id === note.sectionId) : a.sectionIndex;

  openSheet(note ? 'Edit note' : 'New note', `
    ${quote ? `<div class="quote-box">${esc(quote)}</div>` : ''}
    <label class="field"><span>Note</span><textarea id="noteText" placeholder="Type your note… (tip: the keyboard’s mic lets you dictate)">${esc(note ? note.body : '')}</textarea></label>
    <label class="field"><span>Section</span><select id="noteSection">${m.sections.map((s, i) => `<option value="${i}" ${i === secIdx ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label>
    <div class="form-actions">
      ${note ? `<button class="btn danger" id="noteDelete">${icon('trash', 18)}Delete</button><span class="grow"></span>` : ''}
      <button class="btn" data-close>Cancel</button>
      <button class="btn primary" id="noteSave">${note ? 'Save' : 'Add note'}</button>
    </div>`, (body) => {
    const ta = body.querySelector('#noteText');
    setTimeout(() => ta.focus(), 250);
    body.querySelector('#noteSave').onclick = () => {
      const text = ta.value.trim();
      if (!text) { toast('Write something first'); return; }
      const newSec = Number(body.querySelector('#noteSection').value);
      if (note) {
        const oldPara = note.paragraph, oldSec = note.sectionId;
        note.body = text;
        note.updatedAt = Date.now();
        if (m.sections[newSec].id !== note.sectionId) {
          note.sectionId = m.sections[newSec].id;
          note.paragraph = null; note.start = null; note.end = null;
        }
        saveSoon();
        afterNotesChanged(oldPara, oldSec);
        toast('Note saved');
      } else {
        const anc = newSec === a.sectionIndex ? a : { sectionIndex: newSec };
        const n = addNote(text, 'typed', anc);
        toast(`Note added · ${sectionTitleOf(n)}`);
      }
      closeSheet();
      if (wasReading) reader.resume();
    };
    body.querySelector('#noteDelete')?.addEventListener('click', () => {
      if (!window.confirm('Delete this note?')) return;
      deleteNote(note);
      closeSheet();
      toast('Note deleted');
    });
  }, () => { if (wasReading && reader.state === 'paused') reader.resume(); });
}

const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function openNotes({ scope = 'section', paragraph = null } = {}) {
  const m = state.m;
  let curScope = paragraph != null ? 'paragraph' : scope;
  let query = '';

  const draw = (body) => {
    const q = query.trim().toLowerCase();
    let groups;
    if (curScope === 'paragraph') {
      groups = [{ section: section(), notes: notesForParagraph(paragraph) }];
    } else {
      const secs = curScope === 'section' ? [section()] : m.sections;
      groups = secs.map((s) => ({ section: s, notes: m.notes.filter((n) => n.sectionId === s.id) }));
    }
    groups = groups.map((g) => ({
      ...g,
      notes: g.notes
        .filter((n) => !q || n.body.toLowerCase().includes(q) || (n.quote || '').toLowerCase().includes(q))
        .sort((a, b) => ((a.paragraph ?? -1) - (b.paragraph ?? -1)) || ((a.start ?? 0) - (b.start ?? 0)) || a.createdAt - b.createdAt),
    })).filter((g) => g.notes.length);

    const total = m.notes.length;
    body.querySelector('#notesList').innerHTML = groups.length ? groups.map((g) => `
      <div class="notes-group"><h3>${esc(g.section.title)}</h3>
        ${g.notes.map((n) => `<div class="note-card">
          ${n.quote ? `<div class="note-quote">${esc(n.quote)}</div>` : ''}
          <div class="note-body">${esc(n.body)}</div>
          <div class="note-foot">
            ${icon(n.source === 'voice' ? 'mic' : 'edit', 13)}
            <span>${n.paragraph != null ? `¶${n.paragraph + 1} · ` : ''}${new Date(n.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
            <span class="spacer"></span>
            <button data-jump="${esc(n.id)}">Go to</button>
            <button data-edit="${esc(n.id)}">${icon('edit', 14)}Edit</button>
            <button class="del" data-del="${esc(n.id)}" aria-label="Delete note">${icon('trash', 14)}</button>
          </div>
        </div>`).join('')}
      </div>`).join('')
      : `<div class="empty">${q ? 'No notes match your search.' : curScope === 'all' || !total
        ? 'No notes yet.<br>While listening, tap the mic and say <b>“take a note…”</b>, or tap a paragraph and choose <b>Comment</b>.'
        : 'No notes on this section yet.'}</div>`;
  };

  openSheet(paragraph != null ? `Notes · ¶${paragraph + 1}` : 'Notes', `
    ${paragraph == null ? `<div class="seg-toggle" id="scopeToggle">
      <button data-scope="section" class="${curScope === 'section' ? 'on' : ''}">This section</button>
      <button data-scope="all" class="${curScope === 'all' ? 'on' : ''}">All (${m.notes.length})</button>
    </div>
    <label class="search">${icon('search', 18)}<input type="search" id="noteSearch" placeholder="Search notes"></label>` : ''}
    <div id="notesList"></div>
    <div class="form-actions" style="margin-top:14px">
      ${paragraph != null ? `<button class="btn" id="addHere">${icon('commentPlus', 18)}Add note here</button>` : ''}
      <span class="grow"></span>
      <button class="btn" id="notesExport">${icon('download', 18)}Download</button>
    </div>`, (body) => {
    draw(body);
    body.querySelector('#scopeToggle')?.addEventListener('click', (e) => {
      const s = e.target.closest('[data-scope]')?.dataset.scope;
      if (!s) return;
      curScope = s;
      body.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('on', b.dataset.scope === s));
      draw(body);
    });
    body.querySelector('#noteSearch')?.addEventListener('input', (e) => { query = e.target.value; draw(body); });
    body.querySelector('#addHere')?.addEventListener('click', () => openNoteEditor({ anchor: { sectionIndex: state.sectionIndex, p: paragraph } }));
    body.querySelector('#notesExport').onclick = () => openExport();
    body.addEventListener('click', (e) => {
      const find = (attr) => m.notes.find((n) => n.id === e.target.closest(`[${attr}]`)?.getAttribute(attr));
      const del = find('data-del');
      if (del) { if (window.confirm('Delete this note?')) { deleteNote(del); draw(body); } return; }
      const edit = find('data-edit');
      if (edit) { openNoteEditor({ note: edit }); return; }
      const jump = find('data-jump');
      if (jump) { closeSheet(); jumpToNote(jump); }
    });
  });
}

function jumpToNote(note) {
  const idx = state.m.sections.findIndex((s) => s.id === note.sectionId);
  if (idx < 0) return;
  if (idx !== state.sectionIndex) selectSection(idx);
  if (note.paragraph != null) {
    state.selectedParagraph = note.paragraph;
    renderSelected();
    paraEl(note.paragraph)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

// ============================================================================
// Voice commands
// ============================================================================

function looksLikeCommand(text) {
  const first = tokens(text)[0]?.word;
  if (!first) return false;
  if (state.settings.requireWakeWord) return ['reader', 'hey', 'ok', 'okay'].includes(first);
  return COMMAND_LEAD_WORDS.has(first);
}

function userStartedSpeaking(partial) {
  if (state.dictating || reader.state !== 'speaking' || !looksLikeCommand(partial)) return;
  captureAnchor();
  state.resumeAfterCommand = true;
  reader.pause();
}

function resumeIfNeeded() {
  state.pendingAnchor = null;
  if (state.resumeAfterCommand && reader.state === 'paused' && !state.dictating) reader.resume();
  state.resumeAfterCommand = false;
}

async function pushToTalk() {
  if (!state.m) return;
  if (!recognitionSupported || state.voiceBroken) { openCommandBox(); return; }
  if (listener.mode === 'oneShot') { listener.stop(); resumeIfNeeded(); return; }
  reader.stopAnnouncement();
  captureAnchor();
  if (reader.state === 'speaking') { state.resumeAfterCommand = true; reader.pause(); }
  if (state.handsFree) { listener.discard(); return; }
  listener.start('oneShot');
  renderControls();
  renderBanners();
}

function setHandsFree(on) {
  if (on && (!recognitionSupported || state.voiceBroken)) { voiceError(null, 'unsupported'); return; }
  state.handsFree = on;
  if (on) {
    if (!listener.start('handsFree')) state.handsFree = false;
    else toast(state.settings.requireWakeWord ? 'Hands-free on. Start commands with “Reader…”' : 'Hands-free on. Just say a command.');
  } else if (!state.dictating) {
    listener.stop();
  }
  keepAwake(state.handsFree || reader.state === 'speaking');
  renderControls();
  renderBanners();
}

function handleUtterance(text) {
  state.lastHeard = text;
  if (state.dictating) { handleDictation(text); return; }
  const cmd = parseCommand(text, { requireWakeWord: state.settings.requireWakeWord });
  if (cmd.type === 'unknown') {
    state.lastCmd = 'not a command';
    renderControls();
    if (state.handsFree) resumeIfNeeded();
    else say('Sorry, I didn’t catch that. Say “help” to hear what you can say.').then(resumeIfNeeded);
    return;
  }
  captureAnchor();
  perform(cmd);
}

const LABELS = {
  read: 'Read section', goTo: 'Go to section', restartSection: 'Start over', pause: 'Pause', stop: 'Stop', resume: 'Resume',
  repeatSentence: 'Repeat', skipParagraph: 'Skip paragraph', previousParagraph: 'Previous paragraph', addNote: 'Note added',
  startDictation: 'Start note', endDictation: 'Save note', cancelDictation: 'Cancel note', deleteLastNote: 'Delete last note',
  readNotes: 'Read notes', faster: 'Faster', slower: 'Slower', whereAmI: 'Where am I', listSections: 'List chapters', help: 'Help',
};

function perform(cmd) {
  const m = state.m;
  if (!m) return;
  state.lastCmd = LABELS[cmd.type] || '';
  renderControls();
  const clear = () => { state.resumeAfterCommand = false; state.pendingAnchor = null; };

  switch (cmd.type) {
    case 'read': {
      const idx = resolveRef(cmd.ref, m.sections, state.sectionIndex);
      if (idx == null) return notFound(cmd.ref);
      clear();
      selectSection(idx, { read: true, announce: true });
      break;
    }
    case 'goTo': {
      const idx = resolveRef(cmd.ref, m.sections, state.sectionIndex);
      if (idx == null) return notFound(cmd.ref);
      clear();
      selectSection(idx);
      say(m.sections[idx].title);
      break;
    }
    case 'restartSection': clear(); readFrom(0, true); break;
    case 'pause': clear(); reader.pause(); break;
    case 'stop': clear(); reader.stop(); break;
    case 'resume':
      clear();
      if (reader.state === 'paused') reader.resume();
      else if (reader.state === 'idle') readFrom(reader.p ?? state.selectedParagraph ?? 0);
      break;
    case 'repeatSentence': clear(); if (reader.p != null) reader.repeatSentence(); else readFrom(state.selectedParagraph ?? 0); break;
    case 'skipParagraph':
    case 'previousParagraph': {
      clear();
      const cur = reader.p ?? state.selectedParagraph ?? 0;
      const target = cmd.type === 'skipParagraph' ? cur + 1 : cur - 1;
      if (target >= section().paragraphs.length) { reader.stop(); sectionFinished(); } else readFrom(Math.max(0, target));
      break;
    }
    case 'addNote': {
      const note = addNote(cmd.text, 'voice');
      confirmAloud(`Note added to ${sectionTitleOf(note)}`).then(resumeIfNeeded);
      toast(`Note added · ${sectionTitleOf(note)}`);
      break;
    }
    case 'startDictation': beginDictation(); break;
    case 'endDictation': if (state.dictating) finishDictation(); else resumeIfNeeded(); break;
    case 'cancelDictation': if (state.dictating) cancelDictation(); else resumeIfNeeded(); break;
    case 'deleteLastNote': {
      const last = [...m.notes].sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!last) { say('You don’t have any notes yet.').then(resumeIfNeeded); break; }
      deleteNote(last);
      confirmAloud(`Deleted your last note on ${sectionTitleOf(last)}.`).then(resumeIfNeeded);
      break;
    }
    case 'readNotes': readNotesAloud(cmd.ref); break;
    case 'faster':
    case 'slower': {
      const r = Math.min(2, Math.max(0.5, +(state.settings.rate + (cmd.type === 'faster' ? 0.15 : -0.15)).toFixed(2)));
      setRate(r);
      toast(`Speed ${r.toFixed(2)}×`);
      state.pendingAnchor = null;
      if (reader.state !== 'idle') { state.resumeAfterCommand = false; reader.repeatSentence(); }
      break;
    }
    case 'whereAmI': {
      let msg = `You're in ${section().title}`;
      const p = state.pendingAnchor?.p ?? reader.p;
      if (p != null) msg += `, paragraph ${p + 1} of ${section().paragraphs.length}`;
      const n = m.notes.filter((x) => x.sectionId === section().id).length;
      msg += `. ${n ? n : 'No'} note${n === 1 ? '' : 's'} on this section.`;
      say(msg).then(resumeIfNeeded);
      break;
    }
    case 'listSections':
      say(`There are ${m.sections.length} sections. ${m.sections.slice(0, 40).map((s) => s.title).join('. ')}.`).then(resumeIfNeeded);
      break;
    case 'help': say(SPOKEN_HELP).then(resumeIfNeeded); break;
    default: resumeIfNeeded();
  }
}

function notFound(ref) {
  say(`I couldn't find ${describeRef(ref)}.`).then(resumeIfNeeded);
}

function readNotesAloud(ref) {
  const m = state.m;
  let notes, scope;
  if (ref.kind === 'title' && ref.title === '*') {
    notes = m.sections.flatMap((s) => m.notes.filter((n) => n.sectionId === s.id));
    scope = 'the whole manuscript';
  } else {
    const idx = resolveRef(ref, m.sections, state.sectionIndex);
    if (idx == null) return notFound(ref);
    notes = m.notes.filter((n) => n.sectionId === m.sections[idx].id).sort((a, b) => (a.paragraph ?? -1) - (b.paragraph ?? -1));
    scope = m.sections[idx].title;
  }
  if (!notes.length) { say(`You don't have any notes on ${scope}.`).then(resumeIfNeeded); return; }
  let text = `You have ${plural(notes.length, 'note')} on ${scope}. `;
  notes.forEach((n, i) => {
    text += `Note ${i + 1}`;
    if (n.quote) text += `, on the line “${truncate(n.quote, 120)}”`;
    text += `: ${n.body} `;
  });
  say(text).then(resumeIfNeeded);
}

// ---- dictation (longer notes) ----

function beginDictation({ prompt = 'Go ahead. Say “end note” when you’re done.', autoFinish = false } = {}) {
  state.dictating = true;
  state.draft = '';
  state.dictationAutoFinish = autoFinish;
  listener.silenceMs = 2200;
  renderBanners();
  renderControls();
  const startListening = () => {
    if (!state.dictating) return;
    if (listener.mode === 'off') {
      state.dictationOwnsListener = true;
      if (!listener.start('handsFree')) cancelDictation(true);
    } else {
      listener.discard();
    }
  };
  // Speak the prompt first, then listen, so the mic doesn't pick up the prompt.
  if (listener.mode === 'handsFree') listener.discard();
  say(prompt).then(startListening);
}

function handleDictation(text) {
  const cmd = parseCommand(text);
  const short = tokens(text).length <= 4;
  if (cmd.type === 'endDictation' && short) { finishDictation(); return; }
  if (cmd.type === 'cancelDictation' && short) { cancelDictation(); return; }
  let segment = text;
  let finish = false;
  const m = /[\s,.;:-]*(end|save|finish) (the )?(note|comment)[\s.!]*$/i.exec(segment);
  if (m) { segment = segment.slice(0, m.index); finish = true; }
  segment = segment.trim().replace(/^,|,$/g, '');
  if (segment) state.draft += (state.draft ? ' ' : '') + segment;
  renderBanners();
  if (finish || (state.dictationAutoFinish && state.draft)) finishDictation();
}

function endDictationMode() {
  state.dictating = false;
  state.draft = '';
  state.dictationAutoFinish = false;
  listener.silenceMs = 1200;
  if (state.dictationOwnsListener && !state.handsFree) listener.stop();
  state.dictationOwnsListener = false;
  renderBanners();
  renderControls();
}

function finishDictation() {
  const body = state.draft.trim();
  endDictationMode();
  if (!body) { say('The note was empty, so I didn’t save it.').then(resumeIfNeeded); return; }
  const note = addNote(sentenceCase(body), 'voice');
  toast(`Note saved · ${sectionTitleOf(note)}`);
  confirmAloud(`Note saved to ${sectionTitleOf(note)}`).then(resumeIfNeeded);
}

function cancelDictation(silent = false) {
  endDictationMode();
  if (silent) { resumeIfNeeded(); return; }
  say('Note discarded.').then(resumeIfNeeded);
}

/** One tap: pause, record one sentence, attach it to the line being read, carry on. */
function quickVoiceNote() {
  if (!state.m) return;
  if (state.dictating) { finishDictation(); return; }
  if (!recognitionSupported || state.voiceBroken) { openNoteEditor(); return; }
  reader.stopAnnouncement();
  captureAnchor();
  if (reader.state === 'speaking') { state.resumeAfterCommand = true; reader.pause(); }
  beginDictation({ prompt: 'Note.', autoFinish: true });
}

// ---- when the browser's speech recognition can't be used ----

function voiceError(msg, code) {
  const wasDictating = state.dictating;
  state.handsFree = false;
  if (wasDictating) endDictationMode();
  listener.stop();
  if (code === 'audio-capture') { toast(msg, 6000); resumeIfNeeded(); renderControls(); renderBanners(); return; }
  state.voiceBroken = true;
  renderControls();
  renderBanners();
  const why = msg || (recognitionSupported
    ? 'Voice recognition isn’t working in this browser.'
    : 'This browser can’t listen for voice commands.');
  openSheet('Microphone', `
    <p class="hint" style="font-size:15px;color:var(--text)">${esc(why)}</p>
    <div class="menu-label">Works everywhere: the keyboard mic</div>
    <p class="hint">Tap <b>Type or dictate</b>, then tap the ${icon('mic', 14, 'inline-ic')} on the iPhone keyboard and say a command such as
    “take a note, the pacing drags here” or “read chapter two”. Until you tap <b>Try voice again</b>, the mic button opens this box.</p>
    <div class="form-actions">
      ${recognitionSupported ? `<button class="btn" id="retryVoice">Try voice again</button>` : ''}
      <span class="grow"></span>
      <button class="btn primary" id="openBox">${icon('edit', 18)}Type or dictate</button>
    </div>`, (body) => {
    body.querySelector('#openBox').onclick = () => openCommandBox(wasDictating ? 'take a note ' : '');
    body.querySelector('#retryVoice')?.addEventListener('click', () => {
      state.voiceBroken = false;
      closeSheet();
      pushToTalk();
    });
  }, () => resumeIfNeeded());
}

function openCommandBox(prefill = '') {
  if (!state.m) return;
  reader.stopAnnouncement();
  captureAnchor();
  if (reader.state === 'speaking') { state.resumeAfterCommand = true; reader.pause(); }
  let submitted = false;
  openSheet('Type or dictate', `
    <form id="cmdForm">
      <label class="field"><span>Command or note</span>
        <input type="text" id="cmdText" enterkeyhint="go" autocomplete="off" autocapitalize="sentences" value="${esc(prefill)}"
          placeholder="e.g. take a note, this scene drags"></label>
    </form>
    <p class="hint">Tap the ${icon('mic', 14, 'inline-ic')} on the keyboard to speak instead of typing. Anything that isn’t a command, like “the dialogue feels stiff”, is saved as a note on the line being read.</p>
    <div class="quick-cmds">
      ${['take a note ', 'read next chapter', 'read my notes', 'where am I', 'repeat that', 'faster', 'slower']
        .map((c) => `<button type="button" class="chip" data-cmd="${esc(c)}">${esc(c.trim())}</button>`).join('')}
    </div>
    <div class="form-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="cmdGo">Go</button></div>`, (body) => {
    const input = body.querySelector('#cmdText');
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 250);
    const go = () => {
      const text = input.value.trim();
      if (!text) return;
      submitted = true;
      closeSheet();
      runTypedCommand(text);
    };
    body.querySelector('#cmdForm').onsubmit = (e) => { e.preventDefault(); go(); };
    body.querySelector('#cmdGo').onclick = go;
    body.querySelector('.quick-cmds').onclick = (e) => {
      const c = e.target.closest('[data-cmd]')?.dataset.cmd;
      if (!c) return;
      if (c.endsWith(' ')) { input.value = c; input.focus(); } else { input.value = c; go(); }
    };
  }, () => { if (!submitted) resumeIfNeeded(); });
}

function runTypedCommand(text) {
  state.lastHeard = text;
  const cmd = parseCommand(text, { requireWakeWord: false });
  if (cmd.type === 'unknown') {
    // Typed text that isn't a command is a note.
    const note = addNote(sentenceCase(text.replace(/^(note|comment)[:,]?\s*/i, '')), 'typed');
    state.lastCmd = 'Note added';
    renderControls();
    toast(`Note added · ${sectionTitleOf(note)}`);
    resumeIfNeeded();
    return;
  }
  if (cmd.type === 'startDictation') { openCommandBox('take a note '); return; }
  perform(cmd);
}

// ---- spoken feedback ----

function say(text, { force = true } = {}) {
  toast(truncate(text, 160), Math.min(9000, 2500 + text.length * 40));
  if (!force || !speechSupported) return Promise.resolve();
  return reader.announce(text);
}
function confirmAloud(text) {
  return say(text, { force: state.settings.speakConfirmations });
}

const SPOKEN_HELP = 'You can say: read chapter three. Read the next chapter. Go to the prologue. Pause, resume, or stop. '
  + 'Repeat that. Faster, or slower. To leave a note, say: take a note, followed by your comment. '
  + 'For a longer note, say: start a note, then speak, and say: end note when you’re finished. '
  + 'Say: read my notes, to hear the notes on this section. And: where am I, or: list chapters.';

// ============================================================================
// Top bar, controls, banners, toast
// ============================================================================

function renderTopbar() {
  const m = state.m;
  $('backBtn').hidden = !m;
  $('sectionBtn').hidden = !m;
  $('notesBtn').hidden = !m;
  $('docTitle').textContent = m ? m.title : 'ManuReader';
  if (m) {
    $('sectionBtn').innerHTML = `<span>${esc(section().title)}</span>${icon('back', 14, 'chev')}`;
    $('sectionBtn').querySelector('.chev').style.transform = 'rotate(-90deg)';
    const n = m.notes.length;
    $('notesBtn').innerHTML = icon('comment') + (n ? `<span class="badge">${n > 99 ? '99+' : n}</span>` : '');
    $('notesBtn').setAttribute('aria-label', `Notes (${n})`);
  }
}

function renderControls() {
  if (!state.m) return;
  const speaking = reader.state === 'speaking';
  $('playBtn').innerHTML = icon(speaking ? 'pause' : 'play', 30);
  $('playBtn').setAttribute('aria-label', speaking ? 'Pause' : 'Read aloud');
  $('prevBtn').disabled = state.sectionIndex === 0;
  $('nextBtn').disabled = state.sectionIndex + 1 >= state.m.sections.length;
  const micOn = listener.mode === 'oneShot' || (state.handsFree && !!state.partial);
  $('micBtn').classList.toggle('on', micOn);
  $('micBtn').innerHTML = icon('mic', 26);
  $('handsFreeBtn').classList.toggle('on', state.handsFree);
  $('handsFreeBtn').setAttribute('aria-pressed', String(state.handsFree));

  let status;
  if (state.dictating) status = 'Recording note…';
  else if (listener.mode === 'oneShot') status = 'Listening…';
  else if (state.handsFree) status = state.settings.requireWakeWord ? 'Hands-free · say “Reader…”' : 'Hands-free on';
  else status = speaking ? 'Reading' : reader.state === 'paused' ? 'Paused' : 'Tap ▶ or the mic';
  $('status').textContent = status;

  $('heard').innerHTML = state.lastHeard
    ? `${icon('mic', 12, 'inline')} “${esc(truncate(state.lastHeard, 60))}”${state.lastCmd ? ` → <b>${esc(state.lastCmd)}</b>` : ''}`
    : '';
  const inl = $('heard').querySelector('.inline');
  if (inl) { inl.style.display = 'inline'; inl.style.verticalAlign = '-1px'; }
}

function renderBanners() {
  const box = $('banners');
  if (!state.m) { box.innerHTML = ''; return; }
  if (state.dictating) {
    const live = [state.draft, state.partial].filter(Boolean).join(' ');
    box.innerHTML = `<div class="banner">
      <div class="banner-row"><span class="dot"></span><b>Note for ${esc(section().title)}</b></div>
      <div class="live ${live ? '' : 'muted'}" style="margin-top:8px">${esc(live || 'Speak your note…')}</div>
      <div class="actions">
        <span class="muted" style="flex:1;font-size:13px;align-self:center">${state.dictationAutoFinish ? 'Saves when you pause' : 'Say “end note” to save'}</span>
        <button class="btn small" data-dict="cancel">Cancel</button>
        <button class="btn small primary" data-dict="save">Save</button>
      </div></div>`;
    return;
  }
  if (listener.mode === 'oneShot' || (state.handsFree && state.partial)) {
    box.innerHTML = `<div class="banner"><div class="banner-row"><span class="dot"></span>
      <span class="live ${state.partial ? '' : 'muted'}">${state.partial ? `“${esc(state.partial)}”` : 'Listening… say a command'}</span></div></div>`;
    return;
  }
  box.innerHTML = '';
}

let toastTimer = null;
function toast(text, ms = 2800) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---- keep the screen awake while reading / listening ----
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not supported or not allowed */ }
}

// ============================================================================
// Sheets: menu, chapters, export, settings, help
// ============================================================================

let sheetOnClose = null;
function openSheet(title, html, onMount, onClose) {
  hideActionPop();
  $('toast').hidden = true;
  sheetOnClose = null; // replacing one sheet with another isn't closing it
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheet').hidden = false;
  $('sheetBackdrop').hidden = false;
  $('sheetBody').scrollTop = 0;
  sheetOnClose = onClose || null;
  $('sheetBody').querySelectorAll('[data-close]').forEach((b) => { b.onclick = closeSheet; });
  onMount?.($('sheetBody'));
}

function closeSheet() {
  if ($('sheet').hidden) return;
  $('sheet').hidden = true;
  $('sheetBackdrop').hidden = true;
  $('sheetBody').innerHTML = '';
  const cb = sheetOnClose;
  sheetOnClose = null;
  cb?.();
}

const menuItem = (act, ic, title, sub, cls = '') => `<li><button class="menu-item ${cls}" data-act="${act}">${icon(ic)}<span class="mi-text"><div class="mi-title">${esc(title)}</div>${sub ? `<div class="mi-sub">${esc(sub)}</div>` : ''}</span></button></li>`;

function openMenu() {
  const inDoc = !!state.m;
  openSheet(inDoc ? state.m.title : 'ManuReader', `<ul class="menu">
    ${menuItem('upload', 'upload', 'Upload a document', 'Word, PDF, text, Markdown, RTF or HTML')}
    ${inDoc ? menuItem('download', 'download', 'Download…', 'Manuscript with comments, notes, or a backup') : menuItem('backup', 'download', 'Download backup', 'All documents and notes in one file')}
    ${inDoc ? '' : menuItem('restore', 'restore', 'Restore from backup', 'Upload a ManuReader backup (.json)')}
    ${inDoc ? menuItem('chapters', 'list', 'Chapters & sections', '') : ''}
    ${inDoc ? menuItem('typecmd', 'edit', 'Type or dictate a command', 'Uses the keyboard mic. Works even when voice commands don’t.') : ''}
    <li class="menu-sep"></li>
    ${menuItem('settings', 'settings', 'Voice & reading settings', '')}
    ${menuItem('help', 'help', 'Voice commands & tips', '')}
    ${inDoc ? menuItem('library', 'book', 'Back to library', '') : ''}
  </ul>`, (body) => {
    body.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (!a) return;
      if (a === 'upload' || a === 'restore') { closeSheet(); pickFiles(); }
      if (a === 'download') openExport();
      if (a === 'backup') { closeSheet(); await downloadBackup(); }
      if (a === 'chapters') openChapters();
      if (a === 'typecmd') openCommandBox();
      if (a === 'settings') openSettings();
      if (a === 'help') openHelp();
      if (a === 'library') { closeSheet(); go('#/'); }
    });
  });
}

function openChapters() {
  const m = state.m;
  openSheet('Chapters & sections', `<ul class="sec-list">${m.sections.map((s, i) => {
    const n = m.notes.filter((x) => x.sectionId === s.id).length;
    const words = sectionWordCount(s);
    const cur = i === state.sectionIndex;
    return `<li><button class="sec-item ${cur ? 'current' : ''}" data-sec="${i}">
      <span class="sec-num">${i + 1}</span>
      <span class="sec-main"><div class="sec-title">${esc(s.title)}</div><div class="sec-meta">${words.toLocaleString()} words · ~${Math.max(1, Math.round(words / 165))} min</div></span>
      ${n ? `<span class="sec-notes">${icon('comment', 14)}${n}</span>` : ''}
      ${cur ? `<span class="now">${icon(reader.state === 'speaking' ? 'speaker' : 'check', 18)}</span>` : ''}
    </button></li>`;
  }).join('')}</ul>`, (body) => {
    body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sec]');
      if (!b) return;
      const wasReading = reader.state === 'speaking';
      closeSheet();
      selectSection(Number(b.dataset.sec), { read: wasReading });
    });
    body.querySelector('.sec-item.current')?.scrollIntoView({ block: 'center' });
  });
}

function openExport() {
  const m = state.m;
  const n = m.notes.length;
  openSheet('Download', `
    <p class="hint">On iPhone, choose <b>Save to Files</b> in the share sheet, or send it by Mail or Messages.</p>
    <ul class="menu">
      ${menuItem('docx', 'word', 'Manuscript with comments (.docx)', `The full text with your ${plural(n, 'note')} as margin comments. Opens in Word, Pages and Google Docs.`)}
      ${menuItem('notesdocx', 'word', 'Notes only (.docx)', 'Your notes grouped by chapter, with the lines they refer to')}
      ${menuItem('notesmd', 'markdown', 'Notes only (.md)', 'Plain text with Markdown formatting')}
      <li class="menu-sep"></li>
      ${menuItem('backup', 'download', 'Backup of everything (.json)', 'All documents and notes. Upload it later to restore, or to move to another device.')}
    </ul>`, (body) => {
    body.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act;
      if (!a) return;
      const base = safeFileName(m.title);
      if (a === 'docx') await download(manuscriptDocx(m), `${base} (with comments).docx`);
      if (a === 'notesdocx') await download(notesDocx(m), `${base} – notes.docx`);
      if (a === 'notesmd') await download(new Blob([notesMarkdown(m)], { type: 'text/markdown' }), `${base} – notes.md`);
      if (a === 'backup') await downloadBackup();
    });
  });
}

async function download(blob, name) {
  try {
    const r = await deliverFile(blob, name);
    if (r === 'downloaded') toast(`Downloaded “${name}”`);
    if (r === 'shared') toast('Saved');
  } catch (e) {
    toast('Download failed: ' + e.message, 5000);
  }
}

async function downloadBackup() {
  const date = new Date().toISOString().slice(0, 10);
  await download(new Blob([backupJSON(state.library)], { type: 'application/json' }), `ManuReader backup ${date}.json`);
}

function openSettings() {
  const s = state.settings;
  const voiceOptions = () => {
    const voices = listVoices();
    const opt = (v) => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === s.voiceURI ? 'selected' : ''}>${esc(voiceLabel(v))}</option>`;
    const better = voices.filter((v) => voiceTier(v) !== 'standard');
    const rest = voices.filter((v) => voiceTier(v) === 'standard');
    return `<option value="" ${!s.voiceURI ? 'selected' : ''}>Automatic (best available)</option>
      <option value="system" ${s.voiceURI === 'system' ? 'selected' : ''}>iPhone default (your Spoken Content voice)</option>
      ${better.length ? `<optgroup label="Enhanced &amp; Premium">${better.map(opt).join('')}</optgroup>` : ''}
      ${rest.length ? `<optgroup label="${better.length ? 'Standard' : 'Voices'}">${rest.map(opt).join('')}</optgroup>` : ''}`;
  };
  const voiceCount = () => listVoices().filter((v) => voiceTier(v) !== 'standard').length;
  const toggle = (key, title, sub) => `<label class="toggle-row"><span class="tr-text"><div>${esc(title)}</div>${sub ? `<div class="tr-sub">${esc(sub)}</div>` : ''}</span>
    <span class="switch"><input type="checkbox" data-key="${key}" ${s[key] ? 'checked' : ''}><span></span></span></label>`;

  openSheet('Voice & reading', `
    ${speechSupported ? '' : '<p class="hint" style="color:var(--danger)">This browser can’t read aloud.</p>'}
    <label class="field"><span>Voice</span><select id="voiceSel">${voiceOptions()}</select></label>
    <p class="hint" id="voiceInfo"></p>
    <details class="hint voice-help"><summary>Can’t find a voice you downloaded?</summary>
      <ol>
        <li>After downloading a voice, <b>fully close ManuReader and Safari</b> (swipe them away) and reopen. Safari only reads the voice list when it starts.</li>
        <li>Look for it under <b>Enhanced &amp; Premium</b> above, and tap <b>Preview voice</b>.</li>
        <li>If it isn’t listed, choose <b>iPhone default</b>, then on your iPhone go to <b>Settings › Accessibility › Spoken Content › Voices › English</b> and tick the downloaded voice. ManuReader will then use whatever voice is ticked there.</li>
        <li>Some iOS versions don’t let web pages use downloaded voices at all. If none of this works, that’s an Apple limit, and only the native app gets around it.</li>
      </ol>
    </details>
    <label class="field"><span class="row-between"><span>Speed</span><span id="rateVal">${s.rate.toFixed(2)}×</span></span>
      <input type="range" id="rate" min="0.5" max="2" step="0.05" value="${s.rate}"></label>
    <div style="margin:-4px 0 16px"><button class="btn small" id="preview">${icon('speaker', 16)}Preview voice</button></div>
    <label class="field"><span class="row-between"><span>Text size</span><span id="fontVal">${s.fontSize}px</span></span>
      <input type="range" id="font" min="15" max="32" step="1" value="${s.fontSize}"></label>
    ${toggle('autoAdvance', 'Continue to the next chapter', 'Keep reading when a section ends')}
    ${toggle('speakConfirmations', 'Speak confirmations', 'e.g. “Note added to Chapter 3”')}
    ${toggle('requireWakeWord', 'Require “Reader” wake word', 'Hands-free mode only reacts to commands starting with “Reader…”. Useful in noisy places.')}
  `, (body) => {
    body.querySelector('#voiceSel').onchange = (e) => { s.voiceURI = e.target.value; reader.voiceURI = s.voiceURI; saveSettings(s); };
    body.querySelector('#rate').oninput = (e) => { setRate(Number(e.target.value)); body.querySelector('#rateVal').textContent = `${s.rate.toFixed(2)}×`; };
    body.querySelector('#rate').onchange = () => { if (reader.state === 'speaking') reader.repeatSentence(); };
    body.querySelector('#font').oninput = (e) => { s.fontSize = Number(e.target.value); applyFont(); saveSettings(s); body.querySelector('#fontVal').textContent = `${s.fontSize}px`; };
    body.querySelector('#preview').onclick = () => reader.announce('This is how your manuscript will sound.');
    body.querySelectorAll('[data-key]').forEach((cb) => {
      cb.onchange = () => { s[cb.dataset.key] = cb.checked; saveSettings(s); renderControls(); };
    });
    const refresh = () => {
      const sel = body.querySelector('#voiceSel');
      if (!sel) return false;
      sel.innerHTML = voiceOptions();
      const info = body.querySelector('#voiceInfo');
      if (info) info.textContent = voiceCount() ? `${voiceCount()} enhanced/premium voice${voiceCount() === 1 ? '' : 's'} found.` : 'No enhanced or premium voices found in this browser yet.';
      return true;
    };
    onVoicesChanged(refresh);
    // iPhone loads the voice list late and doesn't always announce it.
    let tries = 0;
    const poll = setInterval(() => { if (!refresh() || ++tries > 10) clearInterval(poll); }, 500);
    refresh();
  });
}

function setRate(r) {
  state.settings.rate = r;
  reader.rate = r;
  saveSettings(state.settings);
}

function applyFont() {
  document.documentElement.style.setProperty('--font-size', `${state.settings.fontSize}px`);
}

function openHelp() {
  const cmd = (say, what) => `<div class="help-cmd"><b>${esc(say)}</b><span>${esc(what)}</span></div>`;
  openSheet('Voice commands & tips', `
    <div class="menu-label">How to talk to it</div>
    <p class="hint"><b>Mic button</b>: tap it and say one command. Reading pauses while you speak.<br>
    <b>Ear button</b> (hands-free): listens all the time, so you can just talk. Works best with headphones or in the car; on iPhone, if reading goes quiet while it’s on, use the mic button instead.<br>
    <b>Pencil-mic button</b> (bottom right): record a quick note on the line being read.</p>
    ${recognitionSupported ? '' : '<p class="hint" style="color:var(--danger)">Voice commands aren’t supported in this browser. On iPhone use Safari; on a computer use Chrome, Edge or Safari.</p>'}
    <div class="menu-label">Reading</div>
    ${cmd('“Read chapter three” · “Read part II”', 'Start reading a section by number')}
    ${cmd('“Read the prologue” · “Read the chapter called The Lamp”', 'Find a section by title')}
    ${cmd('“Next chapter” · “Previous chapter” · “Go to chapter 5”', 'Move between sections')}
    ${cmd('“Pause” · “Resume” · “Stop”', 'Control reading')}
    ${cmd('“Repeat that” · “Skip” · “Go back” · “Start over”', 'Sentence / paragraph / section')}
    ${cmd('“Faster” · “Slower”', 'Change speed')}
    <div class="menu-label">Notes</div>
    ${cmd('“Take a note: the pacing drags here”', 'Saves a note on the sentence being read')}
    ${cmd('“Start a note” … “End note”', 'Dictate a longer note (“Cancel note” to discard)')}
    ${cmd('“Read my notes” · “Read my notes for chapter two”', 'Hear notes back')}
    ${cmd('“Delete last note”', 'Undo the most recent note')}
    <div class="menu-label">Other</div>
    ${cmd('“Where am I?” · “List chapters” · “Help”', '')}
    <div class="menu-label">Commenting by touch</div>
    <p class="hint">Tap a paragraph for <b>Read from here</b> and <b>Comment</b>. Or select some words (press and hold) and choose <b>Comment on selection</b>. Noted passages are underlined in orange.</p>
    <div class="menu-label">Keyboard (computer)</div>
    <p class="hint"><b>Space</b> play/pause · <b>M</b> mic · <b>N</b> new note · <b>←/→</b> previous/next paragraph</p>
    <div class="menu-label">On iPhone</div>
    <p class="hint">Add ManuReader to your Home Screen (Safari › Share › Add to Home Screen) so it opens full screen and keeps your documents. Keep the app open while it reads: iPhone stops web speech when the screen locks or you switch apps. ManuReader keeps the screen awake while reading.</p>
  `);
}

// ============================================================================
// Wiring
// ============================================================================

function wire() {
  // static icons
  $('backBtn').innerHTML = icon('back', 24);
  $('menuBtn').innerHTML = icon('more', 24);
  $('sheetClose').innerHTML = icon('close', 22);
  $('dzIcon').innerHTML = icon('upload', 28);
  $('pasteBtn').innerHTML = `${icon('paste', 18)}Paste text`;
  $('sampleBtn').innerHTML = `${icon('book', 18)}Try a sample`;
  $('restoreBtn').innerHTML = `${icon('restore', 18)}Restore backup`;
  $('prevBtn').innerHTML = icon('prev', 26);
  $('nextBtn').innerHTML = icon('next', 26);
  $('handsFreeBtn').innerHTML = icon('ear', 24);
  $('commentBtn').innerHTML = `${icon('commentPlus', 18)}Comment`;
  $('voiceNoteBtn').innerHTML = `Voice note${icon('micNote', 18)}`;

  const input = $('fileInput');
  input.accept = ACCEPT;
  input.onchange = () => { handleFiles(input.files); input.value = ''; };

  $('backBtn').onclick = () => go('#/');
  $('menuBtn').onclick = openMenu;
  $('notesBtn').onclick = () => openNotes({ scope: 'section' });
  $('sectionBtn').onclick = openChapters;
  $('pasteBtn').onclick = openPaste;
  $('sampleBtn').onclick = addSample;
  $('restoreBtn').onclick = pickFiles;
  $('sheetClose').onclick = closeSheet;
  $('sheetBackdrop').onclick = closeSheet;

  $('docList').onclick = (e) => {
    const open = e.target.closest('[data-open]');
    if (open) { go('#/doc/' + encodeURIComponent(open.dataset.open)); return; }
    const more = e.target.closest('[data-more]');
    if (more) { const m = state.library.find((x) => x.id === more.dataset.more); if (m) openDocMenu(m); }
  };

  $('playBtn').onclick = togglePlay;
  $('prevBtn').onclick = () => selectSection(state.sectionIndex - 1, { read: reader.state === 'speaking' });
  $('nextBtn').onclick = () => selectSection(state.sectionIndex + 1, { read: reader.state === 'speaking' });
  $('micBtn').onclick = pushToTalk;
  $('handsFreeBtn').onclick = () => setHandsFree(!state.handsFree);
  $('commentBtn').onclick = () => openNoteEditor({
    anchor: anchorFromReader() || { sectionIndex: state.sectionIndex, p: state.selectedParagraph },
  });
  $('voiceNoteBtn').onclick = quickVoiceNote;
  $('banners').onclick = (e) => {
    const d = e.target.closest('[data-dict]')?.dataset.dict;
    if (d === 'save') finishDictation();
    if (d === 'cancel') cancelDictation();
  };

  $('text').addEventListener('click', onTextClick);
  document.addEventListener('selectionchange', onSelectionChange);
  window.addEventListener('scroll', () => { if (!state.selection) hideActionPop(); }, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#actionPop') && !e.target.closest('.para')) hideActionPop();
  });

  // drag & drop upload (computers)
  let dragDepth = 0;
  let overlay = null;
  window.addEventListener('dragenter', (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault();
    if (dragDepth++ === 0) {
      overlay = document.createElement('div');
      overlay.className = 'drop-overlay';
      overlay.textContent = 'Drop to upload';
      document.body.appendChild(overlay);
    }
  });
  window.addEventListener('dragover', (e) => { if (overlay) e.preventDefault(); });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; overlay?.remove(); overlay = null; } });
  window.addEventListener('drop', (e) => {
    if (!overlay) return;
    e.preventDefault();
    dragDepth = 0; overlay.remove(); overlay = null;
    handleFiles(e.dataTransfer.files);
  });

  // keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeSheet(); hideActionPop(); return; }
    if (!state.m || !$('sheet').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'm' || e.key === 'M') pushToTalk();
    else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); $('commentBtn').click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); perform({ type: 'skipParagraph' }); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); perform({ type: 'previousParagraph' }); }
  });

  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow();
    else keepAwake(reader.state === 'speaking' || state.handsFree);
  });
  window.addEventListener('pagehide', saveNow);
}

/** Documents uploaded before the contents-page fix: fold contents entries back into one section. */
async function fixContentsPages() {
  for (const m of state.library) {
    if (m.contentsChecked) continue;
    const folded = foldContents(m.sections.map((sec) => ({ ...sec, paragraphs: [...sec.paragraphs] })));
    const kept = new Set(folded.map((sec) => sec.id));
    const notesSafe = m.notes.every((n) => kept.has(n.sectionId));
    if (folded.length < m.sections.length && notesSafe) {
      const current = m.sections[m.lastSection]?.id;
      m.sections = folded;
      const idx = folded.findIndex((sec) => sec.id === current);
      m.lastSection = idx >= 0 ? idx : 0;
      if (idx < 0) m.lastParagraph = 0;
    }
    m.contentsChecked = true;
    await saveManuscript(m).catch(() => {});
  }
}

async function init() {
  applyFont();
  wire();
  try {
    state.library = await loadAll();
  } catch (e) {
    toast('Couldn’t load your documents: ' + e.message, 6000);
  }
  requestPersistence();
  await fixContentsPages();
  route();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();

// Exposed for automated tests.
globalThis.__manureader = { state, reader, listener, perform, handleUtterance };
