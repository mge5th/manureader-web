// Reads a section aloud with the browser's built-in speech (Apple's voices on iPhone)
// one sentence at a time, reporting which paragraph, sentence and word is being spoken.
//
// Speaking sentence-by-sentence (instead of whole paragraphs) keeps highlighting accurate
// even on browsers without word-boundary events, and avoids Chrome's ~15-second cut-off.

import { sentenceRanges } from './manuscriptParser.js';

const synth = globalThis.speechSynthesis;

export const speechSupported = !!(synth && globalThis.SpeechSynthesisUtterance);

// Joke / effect voices that ship with Apple devices. Never pick these automatically, and hide them.
const NOVELTY = new Set(['albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'good news',
  'jester', 'organ', 'pipe organ', 'superstar', 'trinoids', 'whisper', 'wobble', 'zarvox', 'deranged',
  'hysterical', 'junior', 'ralph', 'fred', 'kathy', 'princess']);
// Robotic-sounding "Eloquence" voices on newer iPhones: allowed, but ranked last.
const ROBOTIC = new Set(['eddy', 'flo', 'grandma', 'grandpa', 'reed', 'rocko', 'sandy', 'shelley']);
// Natural-sounding voices commonly available on iPhone, Mac, Windows and Chrome.
const GOOD = ['ava', 'samantha', 'allison', 'susan', 'zoe', 'evan', 'nathan', 'tom', 'noelle', 'karen',
  'daniel', 'serena', 'kate', 'oliver', 'moira', 'tessa', 'rishi', 'nicky', 'aaron', 'arthur', 'martha',
  'google us english', 'google uk english female', 'microsoft aria', 'microsoft jenny', 'microsoft guy', 'microsoft libby'];

const baseName = (v) => v.name.toLowerCase().replace(/\s*\((enhanced|premium|compact|natural)\)|\s*\(.*\)$/g, '').trim();

/**
 * Apple voices come in compact / enhanced / premium versions. Safari on iPhone often gives them the
 * same plain name ("Ava") and only the identifier says which is which, e.g.
 * com.apple.voice.premium.en-US.Ava, com.apple.voice.enhanced.en-US.Ava, com.apple.ttsbundle.siri_…
 */
export function voiceTier(v) {
  const id = `${v.voiceURI || ''} ${v.name || ''}`.toLowerCase();
  if (id.includes('premium')) return 'premium';
  if (id.includes('enhanced') || id.includes('natural') || id.includes('neural')) return 'enhanced';
  if (id.includes('siri')) return 'siri';
  return 'standard';
}

const REGION = { 'en-us': 'US', 'en-gb': 'UK', 'en-au': 'Australia', 'en-ie': 'Ireland', 'en-za': 'South Africa',
  'en-in': 'India', 'en-ca': 'Canada', 'en-nz': 'New Zealand', 'en-sc': 'Scotland' };

/** A readable label: "Ava · Premium · US". */
export function voiceLabel(v) {
  const base = v.name.replace(/\s*\((enhanced|premium|compact|natural)\)/gi, '').replace(/\s*\(.*\)$/, '').trim();
  const tier = voiceTier(v);
  const lang = (v.lang || '').toLowerCase().replace('_', '-');
  const parts = [base];
  if (tier === 'premium') parts.push('Premium');
  else if (tier === 'enhanced') parts.push('Enhanced');
  else if (tier === 'siri') parts.push('Siri');
  parts.push(REGION[lang] || v.lang);
  if (!v.localService) parts.push('online');
  return parts.join(' · ');
}

export function listVoices() {
  if (!speechSupported) return [];
  const want = (navigator.language || 'en-US').toLowerCase().replace('_', '-');
  const lang = want.slice(0, 2);
  return synth.getVoices()
    .filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith(lang))
    .filter((v) => !NOVELTY.has(baseName(v)))
    .sort((a, b) => quality(b, want) - quality(a, want) || a.name.localeCompare(b.name));
}

function quality(v, want) {
  const base = baseName(v);
  let q = 0;
  if (ROBOTIC.has(base)) return -10;
  const tier = voiceTier(v);
  if (tier === 'premium') q += 40;
  else if (tier === 'enhanced' || tier === 'siri') q += 30;
  else if (v.name.toLowerCase().includes('online')) q += 25;
  const g = GOOD.findIndex((x) => base === x || base.startsWith(x));
  if (g >= 0) q += 20 - g * 0.1;
  if (v.default) q += 5;
  if (v.lang.toLowerCase().replace('_', '-') === want) q += 8;
  if (v.localService) q += 1;
  return q;
}

export function onVoicesChanged(fn) {
  if (!speechSupported) return;
  synth.addEventListener ? synth.addEventListener('voiceschanged', fn) : (synth.onvoiceschanged = fn);
}

export class Reader {
  /**
   * @param {object} hooks
   *   onPosition({ p, s, word }) — p paragraph, s sentence index, word {start,end} in paragraph or null
   *   onState(state)             — 'idle' | 'speaking' | 'paused'
   *   onSectionEnd()             — last sentence of the section finished
   */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.paragraphs = [];
    this.sentences = [];       // per paragraph: [{start,end}]
    this.state = 'idle';
    this.p = null;             // current paragraph
    this.s = 0;                // current sentence within paragraph
    this.word = null;
    this.rate = 1;
    this.voiceURI = '';
    this.announcing = false;
    this.token = 0;            // invalidates callbacks from cancelled utterances
    this.lastActivity = 0;
    this._watchdog = setInterval(() => this._checkStalled(), 2000);
  }

  load(paragraphs) {
    this.stop();
    this.paragraphs = paragraphs;
    this.sentences = paragraphs.map((t) => sentenceRanges(t));
    this.p = null;
    this.s = 0;
    this.word = null;
  }

  get position() { return this.p == null ? null : { p: this.p, s: this.s, word: this.word }; }

  /** Current sentence { start, end, text } within its paragraph, or null. */
  get currentSentence() {
    if (this.p == null) return null;
    const r = (this.sentences[this.p] || [])[this.s];
    if (!r) return null;
    return { ...r, text: this.paragraphs[this.p].slice(r.start, r.end) };
  }

  play(p = 0, s = 0) {
    if (!speechSupported || !this.paragraphs.length) return;
    this.p = Math.max(0, Math.min(p, this.paragraphs.length - 1));
    this.s = Math.max(0, s);
    this._setState('speaking');
    this._speakCurrent();
  }

  pause() {
    if (this.state !== 'speaking') return;
    this.token++;
    synth.cancel();
    this.word = null;
    this._setState('paused');
    this._emitPosition();
  }

  resume() {
    if (this.state !== 'paused' || this.p == null) return;
    this._setState('speaking');
    this._speakCurrent();
  }

  toggle() {
    if (this.state === 'speaking') this.pause();
    else if (this.state === 'paused') this.resume();
    else this.play(this.p ?? 0, 0);
  }

  stop() {
    this.token++;
    if (speechSupported) synth.cancel();
    this.word = null;
    this._setState('idle');
    this._emitPosition();
  }

  clearPosition() {
    this.p = null; this.s = 0; this.word = null;
    this._emitPosition();
  }

  repeatSentence() {
    if (this.p == null) return;
    this.play(this.p, this.s);
  }

  /** Speaks a short message (command feedback). Reading should already be paused. */
  announce(text) {
    return new Promise((resolve) => {
      if (!speechSupported || !text) return resolve();
      if (this.state === 'speaking') this.pause();
      this.token++;
      const token = this.token;
      this.announcing = true;
      synth.cancel();
      const u = this._utterance(text);
      u.rate = Math.min(this.rate * 1.08, 2);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (token === this.token) this.announcing = false;
        resolve();
      };
      u.onend = finish;
      u.onerror = finish;
      // Safety net: some browsers never fire onend for cancelled speech.
      setTimeout(finish, 1500 + text.length * 90 / Math.max(0.5, this.rate));
      setTimeout(() => synth.speak(u), 30);
    });
  }

  stopAnnouncement() {
    if (this.announcing) { this.token++; synth.cancel(); this.announcing = false; }
  }

  // ---- internals ----

  _speakCurrent() {
    const token = ++this.token;
    synth.cancel();
    const sentences = this.sentences[this.p] || [];
    if (this.s >= sentences.length) { this._advance(token); return; }
    const r = sentences[this.s];
    const text = this.paragraphs[this.p].slice(r.start, r.end);
    const u = this._utterance(text);
    const p = this.p;
    this.word = null;
    this._emitPosition();

    u.onboundary = (e) => {
      if (token !== this.token || e.name === 'sentence') return;
      const start = r.start + e.charIndex;
      let len = e.charLength;
      if (!len) {
        const m = /^[\p{L}\p{N}'’-]+/u.exec(text.slice(e.charIndex));
        len = m ? m[0].length : 1;
      }
      this.word = { start, end: Math.min(start + len, r.end) };
      this.lastActivity = Date.now();
      this.hooks.onPosition?.({ p, s: this.s, word: this.word });
    };
    u.onstart = () => { if (token === this.token) this.lastActivity = Date.now(); };
    u.onend = () => { if (token === this.token) this._advance(token); };
    u.onerror = (e) => {
      if (token !== this.token) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      console.warn('Speech error', e.error);
      this._advance(token);
    };
    this.lastActivity = Date.now();
    // A tiny delay after cancel() avoids a Safari bug where the next utterance is dropped.
    setTimeout(() => { if (token === this.token) synth.speak(u); }, 30);
  }

  _advance(token) {
    if (token !== this.token || this.state !== 'speaking') return;
    const sentences = this.sentences[this.p] || [];
    if (this.s + 1 < sentences.length) {
      this.s++;
    } else {
      // next non-empty paragraph
      let next = this.p + 1;
      while (next < this.paragraphs.length && !(this.sentences[next] || []).length) next++;
      if (next >= this.paragraphs.length) {
        this.word = null;
        this._setState('idle');
        this._emitPosition();
        this.hooks.onSectionEnd?.();
        return;
      }
      this.p = next;
      this.s = 0;
      this.hooks.onParagraph?.(this.p);
    }
    this._speakCurrent();
  }

  _utterance(text) {
    const u = new SpeechSynthesisUtterance(text);
    const voices = synth.getVoices();
    const v = this.voiceURI === 'system' ? null
      : (this.voiceURI && voices.find((x) => x.voiceURI === this.voiceURI)) || listVoices()[0];
    if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = navigator.language || 'en-US'; }
    u.rate = this.rate;
    return u;
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.hooks.onState?.(s);
  }

  _emitPosition() { this.hooks.onPosition?.(this.position); }

  /** If the browser silently stopped speaking (e.g. after the app was in the background), carry on. */
  _checkStalled() {
    if (this.state !== 'speaking' || this.announcing) return;
    if (synth.speaking || synth.pending) return;
    if (Date.now() - this.lastActivity < 4000) return;
    this._speakCurrent();
  }
}
