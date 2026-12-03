import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManuscript } from '../js/manuscriptParser.js';

const body = (n) => Array.from({ length: n }, (_, i) => `Sentence number ${i + 1} of the story goes here.`).join(' ');

test('contents page entries (Word style, from .docx headings) are not chapters', () => {
  const text = [
    '# Contents', '', 'Chapter 1 The Storm 3', '', 'Chapter 2 The Lamp 17', '', 'Chapter 3 The Boat 29', '',
    '# Chapter 1: The Storm', '', body(8), '', '# Chapter 2: The Lamp', '', body(8), '', '# Chapter 3: The Boat', '', body(8),
  ].join('\n');
  const m = parseManuscript(text, 't');
  assert.deepEqual(m.sections.map((s) => s.title), ['Contents', 'Chapter 1: The Storm', 'Chapter 2: The Lamp', 'Chapter 3: The Boat']);
});

test('contents lines that became headings are folded into one Contents section', () => {
  const text = [
    'My Novel', '', 'Contents', '', 'Prologue', '', 'Chapter One', '', 'Chapter Two', '', 'Chapter Three', '', 'Epilogue', '',
    'Prologue', '', body(6), '', 'Chapter One', '', body(6), '', 'Chapter Two', '', body(6), '', 'Chapter Three', '', body(6), '', 'Epilogue', '', body(6),
  ].join('\n');
  const m = parseManuscript(text, 't');
  const titles = m.sections.map((s) => s.title);
  assert.deepEqual(titles, ['Opening', 'Contents', 'Prologue', 'Chapter One', 'Chapter Two', 'Chapter Three', 'Epilogue']);
  assert.deepEqual(m.sections[1].paragraphs, ['Prologue', 'Chapter One', 'Chapter Two', 'Chapter Three', 'Epilogue']);
});

test('dot-leader contents lines are not headings', () => {
  const text = [
    'Table of Contents', '', 'Chapter 1 .......... 1', 'Chapter 2 .......... 9', '',
    'Chapter 1', '', body(6), '', 'Chapter 2', '', body(6),
  ].join('\n');
  const m = parseManuscript(text, 't');
  assert.deepEqual(m.sections.map((s) => s.title), ['Table of Contents', 'Chapter 1', 'Chapter 2']);
  assert.ok(!m.sections[0].paragraphs.join(' ').includes('....'));
});

test('a short real chapter is kept when there is no contents page', () => {
  const text = ['Part One', '', 'Chapter 1', '', body(6), '', 'Chapter 2', '', 'Short.', '', 'Chapter 3', '', body(6)].join('\n');
  const m = parseManuscript(text, 't');
  assert.deepEqual(m.sections.map((s) => s.title), ['Part One', 'Chapter 1', 'Chapter 2', 'Chapter 3']);
});
