import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, resolveNumber, resolveTitle } from '../js/commandParser.js';
import { parseManuscript, sentenceRanges } from '../js/manuscriptParser.js';
import { parseNumber } from '../js/numberWords.js';
import { SAMPLE_TEXT } from '../js/sample.js';

const P = (s, o) => parseCommand(s, o);
const num = (n, sectionKind) => ({ kind: 'number', n, sectionKind });

test('read chapter by number', () => {
  assert.deepEqual(P('Read chapter three'), { type: 'read', ref: num(3, 'chapter') });
  assert.deepEqual(P('read chapter 12'), { type: 'read', ref: num(12, 'chapter') });
  assert.deepEqual(P('Please read chapter twenty-one.'), { type: 'read', ref: num(21, 'chapter') });
  assert.deepEqual(P('read part II'), { type: 'read', ref: num(2, 'part') });
  assert.deepEqual(P('read the third chapter'), { type: 'read', ref: num(3, 'chapter') });
  assert.deepEqual(P('can you read section two'), { type: 'read', ref: num(2, 'section') });
  assert.deepEqual(P('start reading chapter four'), { type: 'read', ref: num(4, 'chapter') });
  assert.deepEqual(P('Read chapter 3.'), { type: 'read', ref: num(3, 'chapter') });
});

test('read by title', () => {
  assert.deepEqual(P('read the prologue'), { type: 'read', ref: { kind: 'title', title: 'prologue' } });
  assert.deepEqual(P('Read the chapter called The Lamp'), { type: 'read', ref: { kind: 'title', title: 'The Lamp' } });
});

test('relative navigation', () => {
  assert.deepEqual(P('next chapter'), { type: 'read', ref: { kind: 'next' } });
  assert.deepEqual(P('read the next chapter'), { type: 'read', ref: { kind: 'next' } });
  assert.deepEqual(P('previous section'), { type: 'read', ref: { kind: 'previous' } });
  assert.deepEqual(P('go to the next chapter'), { type: 'goTo', ref: { kind: 'next' } });
  assert.deepEqual(P('go to chapter 5'), { type: 'goTo', ref: num(5, 'chapter') });
});

test('transport', () => {
  assert.equal(P('Pause.').type, 'pause');
  assert.equal(P('stop reading').type, 'stop');
  assert.equal(P('continue').type, 'resume');
  assert.equal(P('keep going please').type, 'resume');
  assert.equal(P('repeat that').type, 'repeatSentence');
  assert.equal(P('start over').type, 'restartSection');
  assert.equal(P('faster').type, 'faster');
  assert.equal(P('slow down').type, 'slower');
});

test('notes', () => {
  assert.deepEqual(P('Take a note: the pacing drags here.'), { type: 'addNote', text: 'The pacing drags here.' });
  assert.deepEqual(P('take a note that Edda should appear earlier'), { type: 'addNote', text: 'Edda should appear earlier.' });
  assert.deepEqual(P("note check the timeline, it's off"), { type: 'addNote', text: "Check the timeline, it's off." });
  assert.deepEqual(P('add a comment love this line'), { type: 'addNote', text: 'Love this line.' });
  assert.equal(P('take a note').type, 'startDictation');
  assert.equal(P('start a note').type, 'startDictation');
  assert.equal(P('end note').type, 'endDictation');
  assert.equal(P('cancel note').type, 'cancelDictation');
  assert.equal(P('delete last note').type, 'deleteLastNote');
});

test('read notes', () => {
  assert.deepEqual(P('read my notes'), { type: 'readNotes', ref: { kind: 'current' } });
  assert.deepEqual(P('read my notes for chapter two'), { type: 'readNotes', ref: num(2, 'chapter') });
  assert.deepEqual(P('read my notes for everything'), { type: 'readNotes', ref: { kind: 'title', title: '*' } });
  assert.deepEqual(P('read all notes'), { type: 'readNotes', ref: { kind: 'title', title: '*' } });
});

test('info', () => {
  assert.equal(P('Where am I?').type, 'whereAmI');
  assert.equal(P('list chapters').type, 'listSections');
  assert.equal(P('what can I say').type, 'help');
});

test('wake word', () => {
  assert.equal(P('pause', { requireWakeWord: true }).type, 'unknown');
  assert.equal(P('Reader, pause', { requireWakeWord: true }).type, 'pause');
  assert.deepEqual(P('hey reader take a note fix this', { requireWakeWord: true }), { type: 'addNote', text: 'Fix this.' });
});

test('narration is not a command', () => {
  assert.equal(P('the wind took her hat before she reached the dock').type, 'unknown');
  assert.equal(P('she cried for help').type, 'unknown');
});

test('numbers', () => {
  assert.equal(parseNumber('three'), 3);
  assert.equal(parseNumber('twenty one'), 21);
  assert.equal(parseNumber('twenty-first'), 21);
  assert.equal(parseNumber('12th'), 12);
  assert.equal(parseNumber('XIV'), 14);
  assert.equal(parseNumber('storm'), null);
});

test('sample manuscript splits into sections', () => {
  const m = parseManuscript(SAMPLE_TEXT, 'Sample');
  assert.deepEqual(m.sections.map((s) => s.title), ['Prologue', 'Chapter 1: Salt and Paper', 'Chapter 2: The Lamp', 'Chapter 3: Visitors', 'Epilogue']);
  assert.equal(m.sections[1].number, 1);
  assert.equal(m.sections[1].kind, 'chapter');
  assert.equal(m.sections[1].paragraphs.length, 3);
});

test('shouty headings with subtitle line', () => {
  const m = parseManuscript('CHAPTER ONE\nThe Beginning\n\nIt was a dark night.\nThe wind howled.\n\nCHAPTER TWO\n\nMorning came.', 'T');
  assert.equal(m.sections.length, 2);
  assert.equal(m.sections[0].title, 'Chapter One: The Beginning');
  assert.deepEqual(m.sections[0].paragraphs, ['It was a dark night. The wind howled.']);
  assert.equal(m.sections[1].number, 2);
});

test('markdown and roman headings', () => {
  const m = parseManuscript('# Part I\n\nIntro text.\n\n## Chapter IV — The Storm\n\nRain.\n\nXII\n\nTwelve.', 'T');
  assert.deepEqual(m.sections.map((s) => s.title), ['Part I', 'Chapter IV — The Storm', 'Chapter XII']);
  assert.deepEqual(m.sections.map((s) => s.number), [1, 4, 12]);
});

test('no headings falls back to chunks', () => {
  const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} text.`).join('\n\n');
  const m = parseManuscript(text, 'T');
  assert.equal(m.sections.length, 3);
  assert.equal(m.sections[0].title, 'Section 1');
});

test('sentence starting with "Chapter" is not a heading', () => {
  const m = parseManuscript('Chapter one was the hardest to write, and I rewrote it many times before it finally felt right to me.\n\nMore text.', 'T');
  assert.equal(m.sections.length, 1);
});

test('resolve sections', () => {
  const m = parseManuscript(SAMPLE_TEXT, 'Sample');
  assert.equal(resolveNumber(2, 'chapter', m.sections), 2);
  assert.equal(resolveTitle('the lamp', m.sections), 2);
  assert.equal(resolveTitle('prologue', m.sections), 0);
  assert.equal(resolveTitle('visitors', m.sections), 3);
});

test('sentence ranges', () => {
  const text = 'Fog until noon. No ships. I should have told her the truth about the lamp.';
  const r = sentenceRanges(text).map(({ start, end }) => text.slice(start, end));
  assert.deepEqual(r, ['Fog until noon.', 'No ships.', 'I should have told her the truth about the lamp.']);
});
