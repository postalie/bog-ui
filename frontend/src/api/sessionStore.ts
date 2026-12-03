// The panel session lives in localStorage["sid"] as JSON; the server keeps only a hash of it.
export const SESSION_KEY = 'sid';
export const SESSION_HEADER = 'X-Sid';
const ROTATE_HEADER = 'X-Sid-Rotate';
const EXPIRES_HEADER = 'X-Sid-Expires';
export const SESSION_WS_PROTOCOL_PREFIX = 'sid.';

export interface StoredSession {
  token: string;
  issuedAt: number;
  rotatedAt: number;
  // Idle deadline (unix ms): every request moves it forward.
  expiresAt: number;
}

export function readSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<StoredSession>;
    return typeof value.token === 'string' && value.token !== ''
      ? {
          token: value.token,
          issuedAt: Number(value.issuedAt) || 0,
          rotatedAt: Number(value.rotatedAt) || 0,
          expiresAt: Number(value.expiresAt) || 0,
        }
      : null;
  } catch {
    return null;
  }
}

function writeSession(session: StoredSession): void {
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* storage blocked: the session lasts until the page is closed */
  }
}

export function clearSession(): void {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing stored */
  }
}

export function sessionToken(): string | null {
  return readSession()?.token ?? null;
}

// Picks up a new token (login, rotation, password change) or a moved idle deadline.
export function applySessionHeaders(headers: Headers): void {
  const rotated = headers.get(ROTATE_HEADER);
  const expiresAt = Number(headers.get(EXPIRES_HEADER)) || 0;
  const current = readSession();
  if (rotated) {
    const now = Date.now();
    writeSession({
      token: rotated,
      issuedAt: current?.issuedAt || now,
      rotatedAt: now,
      expiresAt: expiresAt || current?.expiresAt || 0,
    });
  } else if (current && expiresAt) {
    writeSession({ ...current, expiresAt });
  }
}
