// The panel session lives in localStorage as JSON; the server keeps only a hash of it.
export const SESSION_HEADER = 'X-Sid';
const ROTATE_HEADER = 'X-Sid-Rotate';
const EXPIRES_HEADER = 'X-Sid-Expires';
export const SESSION_WS_PROTOCOL_PREFIX = 'sid.';
const HANDOFF_PARAM = 'sid=';

export interface StoredSession {
  token: string;
  issuedAt: number;
  rotatedAt: number;
  // Idle deadline (unix ms): every request moves it forward.
  expiresAt: number;
}

// One key per base path: several panels on one origin (/a/, /b/) used to keep separate
// cookies by path and must not share or overwrite each other's login now.
function storageKey(): string {
  return `sid:${window.X_UI_BASE_PATH || '/'}`;
}

function parse(raw: string | null): StoredSession | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredSession>;
    if (typeof value.token !== 'string' || value.token === '') return null;
    return {
      token: value.token,
      issuedAt: Number(value.issuedAt) || 0,
      rotatedAt: Number(value.rotatedAt) || 0,
      expiresAt: Number(value.expiresAt) || 0,
    };
  } catch {
    return null;
  }
}

export function readSession(): StoredSession | null {
  try {
    return parse(window.localStorage.getItem(storageKey()));
  } catch {
    return null;
  }
}

// False when the browser blocks site storage: no login can be kept then.
function writeSession(session: StoredSession): boolean {
  try {
    window.localStorage.setItem(storageKey(), JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
}

export function storageAvailable(): boolean {
  try {
    const probe = `${storageKey()}:probe`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

export function clearSession(): void {
  try {
    window.localStorage.removeItem(storageKey());
  } catch {
    /* nothing stored */
  }
}

export function sessionToken(): string | null {
  return readSession()?.token ?? null;
}

// Picks up a new token (login, rotation) or a moved idle deadline from any response.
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

// A restart onto another scheme, port or base path lands on another storage key or origin;
// the session travels in the URL fragment, which is never sent to a server or a Referer.
export function sessionHandoffFragment(): string {
  const session = readSession();
  return session ? `#${HANDOFF_PARAM}${encodeURIComponent(JSON.stringify(session))}` : '';
}

export function consumeSessionHandoff(): void {
  const hash = window.location.hash;
  if (!hash.startsWith(`#${HANDOFF_PARAM}`)) return;
  const session = parse(decodeURIComponent(hash.slice(HANDOFF_PARAM.length + 1)));
  if (session) writeSession(session);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}
