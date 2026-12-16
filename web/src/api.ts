const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '');

export type User = { id: string; username: string; role: 'admin' | 'default'; createdAt: string };
export type Room = {
  id: string; code: string; title: string; description: string; maxParticipants: number;
  visibility: 'public' | 'private'; ownerId?: string; ownerName?: string; createdAt: string;
  address?: string; lastActivityAt?: string;
};

export function getToken() { return localStorage.getItem('arskyroom_token') || ''; }
export function saveSession(token: string, user: User) {
  localStorage.setItem('arskyroom_token', token);
  localStorage.setItem('arskyroom_user', JSON.stringify(user));
}
export function getSavedUser(): User | null {
  try {
    const saved = JSON.parse(localStorage.getItem('arskyroom_user') || 'null');
    if (!saved) return null;
    return { ...saved, username: saved.username || saved.name || saved.email?.split('@')[0] || 'کاربر' } as User;
  } catch { return null; }
}
export function clearSession() {
  localStorage.removeItem('arskyroom_token');
  localStorage.removeItem('arskyroom_user');
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data as T;
}

export async function apiBlob(path: string): Promise<Blob> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${API_BASE}${path}`, { headers });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return response.blob();
}
