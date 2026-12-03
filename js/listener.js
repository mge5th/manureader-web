// Voice commands with the browser's speech recognition (Siri dictation on iPhone).
// Delivers complete utterances, ending each one after a short pause in speech.
//
// Modes:
//   'oneShot'   – mic button: listen for one command, then stop.
//   'handsFree' – keep listening; restarts automatically.

const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const recognitionSupported = !!SR;
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || (globalThis.matchMedia && matchMedia('(display-mode: standalone)').matches);

export class Listener {
  /**
   * hooks: onPartial(text), onSpeechStart(text), onUtterance(text), onEnd(), onError(message), onState(mode)
   */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.mode = 'off';
    this.silenceMs = 1200;
    this.transcript = '';
    this.gen = 0;
    this.rec = null;
    this.timer = null;
    this.quietTimer = null;
    this.heardSpeech = false;
  }

  get supported() { return recognitionSupported; }

  start(mode) {
    if (!SR) { this.hooks.onError?.('Voice commands aren’t supported in this browser. On iPhone use Safari; on a computer use Chrome, Edge or Safari.'); return false; }
    this.mode = mode;
    this.hooks.onState?.(mode);
    this._begin();
    return true;
  }

  stop() {
    const was = this.mode;
    this.mode = 'off';
    this.gen++;
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    try { this.rec && this.rec.abort(); } catch { /* ignore */ }
    this.rec = null;
    this.transcript = '';
    this.heardSpeech = false;
    if (was !== 'off') this.hooks.onState?.('off');
  }

  /** Throw away what's been heard so far (e.g. our own spoken prompt) and listen afresh. */
  discard() {
    if (this.mode === 'off') return;
    this.gen++;
    clearTimeout(this.timer);
    try { this.rec && this.rec.abort(); } catch { /* ignore */ }
    this.transcript = '';
    this.heardSpeech = false;
    this.hooks.onPartial?.('');
    setTimeout(() => { if (this.mode !== 'off') this._begin(); }, 150);
  }

  _begin() {
    const gen = ++this.gen;
    const rec = new SR();
    this.rec = rec;
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = !IS_IOS; // iPhone's continuous mode is unreliable; we restart it ourselves
    rec.maxAlternatives = 1;
    this.transcript = '';
    this.heardSpeech = false;

    rec.onresult = (e) => {
      if (gen !== this.gen) return;
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      text = text.replace(/\s+/g, ' ').trim();
      if (!text) return;
      const first = !this.heardSpeech;
      this.heardSpeech = true;
      this.transcript = text;
      this.hooks.onPartial?.(text);
      if (first || text.split(' ').length <= 3) this.hooks.onSpeechStart?.(text);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this._finish(gen), this.silenceMs);
    };
    rec.onerror = (e) => {
      if (gen !== this.gen) return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
        this.stop();
        this.hooks.onError?.(explain(e.error), e.error);
      }
      // 'no-speech', 'aborted', 'network' → handled in onend
    };
    rec.onend = () => {
      if (gen !== this.gen) return;
      if (this.transcript) { this._finish(gen); return; }
      if (this.mode === 'handsFree') {
        setTimeout(() => { if (gen === this.gen && this.mode === 'handsFree') this._begin(); }, 250);
      } else if (this.mode === 'oneShot') {
        this.stop();
        this.hooks.onEnd?.({ heard: false });
      }
    };

    try {
      rec.start();
    } catch (err) {
      console.warn(err);
      setTimeout(() => { if (gen === this.gen && this.mode !== 'off') this._begin(); }, 400);
    }

    // Push-to-talk gives up after a few quiet seconds.
    clearTimeout(this.quietTimer);
    if (this.mode === 'oneShot') {
      this.quietTimer = setTimeout(() => {
        if (gen === this.gen && !this.heardSpeech) { this.stop(); this.hooks.onEnd?.({ heard: false }); }
      }, 8000);
    }
  }

  _finish(gen) {
    if (gen !== this.gen) return;
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    const text = this.transcript.trim();
    this.gen++;
    try { this.rec && this.rec.abort(); } catch { /* ignore */ }
    this.rec = null;
    this.transcript = '';
    this.heardSpeech = false;
    this.hooks.onPartial?.('');

    const wasOneShot = this.mode === 'oneShot';
    if (wasOneShot) { this.mode = 'off'; this.hooks.onState?.('off'); }
    if (text) this.hooks.onUtterance?.(text);
    if (wasOneShot) this.hooks.onEnd?.({ heard: !!text });
    else if (this.mode === 'handsFree') setTimeout(() => { if (this.mode === 'handsFree' && !this.rec) this._begin(); }, 200);
  }
}

function explain(code) {
  if (code === 'audio-capture') return 'No microphone was found.';
  if (IS_IOS) {
    if (code === 'not-allowed') {
      return 'The microphone is blocked for this site. In Safari tap “aA” (or the page icon) in the address bar › Website Settings › Microphone › Allow. Also check Settings › Apps › Safari › Microphone. Then reload.';
    }
    return 'iPhone speech recognition isn’t available. Turn on Siri (Settings › Siri) and Dictation (Settings › General › Keyboard › Enable Dictation).'
      + (STANDALONE ? ' Some iOS versions block it in Home Screen apps, so try opening the page in Safari itself.' : '')
      + ' Meanwhile you can type or dictate commands with the keyboard mic.';
  }
  return code === 'not-allowed'
    ? 'Microphone access was blocked. Allow it in the browser’s site settings, then reload.'
    : 'Speech recognition isn’t available in this browser. Try Chrome, Edge or Safari.';
}
