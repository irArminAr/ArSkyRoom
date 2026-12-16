import { randomUUID } from 'node:crypto';

const MAX_POINTS = 300;
const MAX_TEXT_LENGTH = 240;

export function sanitizeWhiteboardStroke(input, username = 'کاربر') {
  if (!input || typeof input !== 'object' || !Array.isArray(input.points)) {
    throw new Error('قلم معتبر نیست.');
  }
  const points = input.points.slice(0, MAX_POINTS).map((point) => ({
    x: Math.max(0, Math.min(1, Number(point?.x) || 0)),
    y: Math.max(0, Math.min(1, Number(point?.y) || 0)),
  }));
  if (!points.length) throw new Error('قلم نقطه‌ای برای نمایش ندارد.');
  if (points.length === 1) points.push({ ...points[0] });

  const rawColor = String(input.color || '#e9edf7');
  const color = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : '#e9edf7';
  const width = Math.max(1, Math.min(24, Number(input.width) || 3));
  const tool = ['pen', 'eraser', 'text'].includes(input.tool) ? input.tool : 'pen';
  const text = tool === 'text'
    ? String(input.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_TEXT_LENGTH)
    : undefined;
  if (tool === 'text' && !text) throw new Error('متن روی تخته نمی‌تواند خالی باشد.');

  return {
    id: randomUUID(),
    color,
    width,
    tool,
    ...(text ? { text } : {}),
    points,
    username: String(username || 'کاربر').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 24),
    createdAt: new Date().toISOString(),
  };
}
