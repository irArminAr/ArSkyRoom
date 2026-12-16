import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeWhiteboardStroke } from './whiteboard.js';

test('normalizes pen points, clamps coordinates and creates an ID', () => {
  const stroke = sanitizeWhiteboardStroke({
    tool: 'pen',
    color: '#ffffff',
    width: 4,
    points: [{ x: 2, y: -1 }],
  }, 'Armin');
  assert.match(stroke.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(stroke.points, [{ x: 1, y: 0 }, { x: 1, y: 0 }]);
  assert.equal(stroke.tool, 'pen');
  assert.equal(stroke.username, 'Armin');
});

test('accepts text strokes and sanitizes their text', () => {
  const stroke = sanitizeWhiteboardStroke({
    tool: 'text',
    text: '  Hello\u0000 SkyRoom  ',
    points: [{ x: 0.5, y: 0.5 }],
  });
  assert.equal(stroke.text, 'Hello SkyRoom');
  assert.equal(stroke.tool, 'text');
});

test('rejects empty text and invalid point arrays', () => {
  assert.throws(() => sanitizeWhiteboardStroke({ tool: 'text', text: ' ', points: [{ x: 0, y: 0 }] }), /خالی/);
  assert.throws(() => sanitizeWhiteboardStroke({ points: [] }), /نقطه/);
  assert.throws(() => sanitizeWhiteboardStroke(null), /قلم معتبر/);
});

test('caps the number of points and text length', () => {
  const stroke = sanitizeWhiteboardStroke({
    tool: 'text',
    text: 'x'.repeat(500),
    points: Array.from({ length: 500 }, (_, index) => ({ x: index / 500, y: 0.5 })),
  });
  assert.equal(stroke.points.length, 300);
  assert.equal(stroke.text.length, 240);
});
