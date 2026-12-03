// Spoken / written numbers → integers: "three", "twenty-one", "21st", "third", "XIV".

const UNITS = {
  zero: 0, oh: 0, one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4,
  five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORD_UNITS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16,
  seventeenth: 17, eighteenth: 18, nineteenth: 19,
};
const ORD_TENS = { twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90 };
// Words that are numbers only in context ("go to the end" must not become "go 2 the end").
const HOMOPHONES = new Set(['to', 'too', 'for', 'won', 'ate', 'oh']);

const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

/** Roman numerals → int, or null. */
export function roman(s) {
  const up = String(s).toUpperCase();
  if (!up || !/^[IVXLCDM]+$/.test(up)) return null;
  const v = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < up.length; i++) {
    const cur = v[up[i]];
    if (i + 1 < up.length && cur < v[up[i + 1]]) total -= cur; else total += cur;
  }
  return total > 0 ? total : null;
}

/**
 * Parses the longest number at the start of `words`.
 * Returns { value, consumed } or null.
 */
export function parsePrefix(words, { strict = false, allowRoman = false } = {}) {
  if (!words.length) return null;
  const first = String(words[0]).toLowerCase();

  const digits = first.replace(/\.+$/, '').replace(/(st|nd|rd|th)$/, '');
  if (/^\d+$/.test(digits)) return { value: parseInt(digits, 10), consumed: 1 };

  if (first.includes('-')) {
    const parts = first.split('-').filter(Boolean);
    const r = parsePrefix(parts, { strict });
    if (r && r.consumed === parts.length) return { value: r.value, consumed: 1 };
  }

  if (has(TENS, first)) {
    const t = TENS[first];
    if (words.length > 1) {
      const second = String(words[1]).toLowerCase();
      if (has(UNITS, second) && UNITS[second] > 0 && UNITS[second] < 10 && !(strict && HOMOPHONES.has(second))) {
        return { value: t + UNITS[second], consumed: 2 };
      }
      if (has(ORD_UNITS, second) && ORD_UNITS[second] < 10) return { value: t + ORD_UNITS[second], consumed: 2 };
    }
    return { value: t, consumed: 1 };
  }
  if (has(ORD_TENS, first)) return { value: ORD_TENS[first], consumed: 1 };
  if (has(UNITS, first) && !(strict && HOMOPHONES.has(first))) return { value: UNITS[first], consumed: 1 };
  if (has(ORD_UNITS, first)) return { value: ORD_UNITS[first], consumed: 1 };
  if (allowRoman) {
    const r = roman(first);
    if (r != null) return { value: r, consumed: 1 };
  }
  return null;
}

/** Whole-string parse: "twenty one" → 21, "storm" → null. */
export function parseNumber(text, allowRoman = true) {
  const words = String(text).toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean);
  const r = parsePrefix(words, { allowRoman });
  return r && r.consumed === words.length ? r.value : null;
}
