import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeChatMessage } from './chat.js';

test('normalizes line endings and trims whitespace', () => {
  assert.equal(normalizeChatMessage('  hello\r\nworld  '), 'hello\nworld');
});

test('rejects empty or control-only messages', () => {
  assert.throws(() => normalizeChatMessage('  \u0000  '), /خالی/);
});

test('rejects messages above the documented limit', () => {
  assert.throws(() => normalizeChatMessage('x'.repeat(2001)), /۲۰۰۰/);
});

test('requires a string message', () => {
  assert.throws(() => normalizeChatMessage({ text: 'hello' }), /متن پیام/);
});
