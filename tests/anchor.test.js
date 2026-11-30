import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAnchorText, locateQuote } from '../content/anchor.js';

test('anchor whitespace normalization preserves Vietnamese, code punctuation and emoji', () => {
  assert.equal(normalizeAnchorText('  Tiếng\n Việt\u00a0🌱\tconst x = 2;\u200b '), 'Tiếng Việt 🌱 const x = 2;');
});

test('a unique quote survives whitespace and document position changes', () => {
  const anchor = { version: 1, exact: 'điều  đáng\nnhớ', prefix: 'Bối cảnh cũ', suffix: '', start: 0, end: 14 };
  const result = locateQuote('Một đoạn mới được chèn. Đây là điều đáng nhớ hôm nay.', anchor);
  assert.equal(result.status, 'found');
  assert.equal('Một đoạn mới được chèn. Đây là điều đáng nhớ hôm nay.'.slice(result.start, result.end), 'điều đáng nhớ');
});

test('prefix and suffix choose the correct occurrence of repeated text', () => {
  const text = 'Bài toán thứ nhất: lưu lại để đọc. Bài toán thứ hai: lưu lại để làm.';
  const result = locateQuote(text, { version: 1, exact: 'lưu lại', prefix: 'Bài toán thứ hai: ', suffix: ' để làm.' });
  assert.equal(result.status, 'found');
  assert.equal(result.start, text.lastIndexOf('lưu lại'));
});

test('ambiguous repeated passages never use an obsolete numeric position as a guess', () => {
  assert.equal(locateQuote('cùng đoạn. cùng đoạn.', { version: 1, exact: 'cùng đoạn', prefix: '', suffix: '', start: 0, end: 9 }).status, 'ambiguous');
  assert.equal(locateQuote('abc quote def abc quote def', { version: 1, exact: 'quote', prefix: 'abc ', suffix: ' def' }).status, 'ambiguous');
});

test('partially matching generic context is insufficient to guess a repeated passage', () => {
  const result = locateQuote('a quote x. b quote y.', { version: 1, exact: 'quote', prefix: 'A much longer unmatched a ', suffix: ' completely different' });
  assert.equal(result.status, 'ambiguous');
});

test('missing, malformed and excessively repeated anchors report actionable statuses', () => {
  assert.equal(locateQuote('Trang đã sửa', { version: 1, exact: 'Đoạn cũ' }).status, 'not_found');
  assert.equal(locateQuote('text', { version: 2, exact: 'text' }).status, 'unsupported');
  assert.equal(locateQuote('text', { version: 1, exact: ' \n ' }).status, 'unsupported');
  assert.equal(locateQuote('a '.repeat(500), { version: 1, exact: 'a', prefix: '', suffix: '' }).status, 'ambiguous');
});
