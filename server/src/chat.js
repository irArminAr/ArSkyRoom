export function normalizeChatMessage(value) {
  if (typeof value !== 'string') {
    throw new TypeError('متن پیام معتبر نیست.');
  }
  const normalized = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!normalized) throw new Error('متن پیام خالی است.');
  if (normalized.length > 2000) throw new RangeError('هر پیام حداکثر می‌تواند ۲۰۰۰ نویسه باشد.');
  return normalized;
}
