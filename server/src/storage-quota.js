export function sharedStorageBytes(rooms) {
  return (Array.isArray(rooms) ? rooms : []).reduce((total, room) => {
    const media = Array.isArray(room.mediaFiles) ? room.mediaFiles : [];
    const presentations = Array.isArray(room.presentations) ? room.presentations : [];
    const mediaBytes = media.reduce((sum, item) => sum + Math.max(0, Number(item.size) || 0), 0);
    const presentationBytes = presentations.reduce((sum, item) => sum + Math.max(0, Number(item.size) || 0), 0);
    return total + mediaBytes + presentationBytes;
  }, 0);
}

export function canFitSharedStorage(rooms, incomingBytes, maximumBytes) {
  const size = Number(incomingBytes);
  const max = Number(maximumBytes);
  if (!Number.isFinite(size) || size < 0 || !Number.isFinite(max) || max <= 0) return false;
  return sharedStorageBytes(rooms) + size <= max;
}
