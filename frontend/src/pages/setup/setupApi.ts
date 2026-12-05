import type { z } from 'zod';

import { HttpUtil, type Msg } from '@/utils';

const TOKEN_KEY = 'bog-setup-token';
const TOKEN_HEADER = 'X-Setup-Token';

// The installer's link carries the token in the fragment, which never reaches a server log;
// it is kept for reloads of this tab only and taken out of the address bar.
export function takeSetupToken(): string {
  const fromHash = window.location.hash.slice(1).trim();
  if (fromHash) {
    try {
      window.sessionStorage.setItem(TOKEN_KEY, fromHash);
    } catch {
      /* the token still works for this page view */
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return fromHash;
  }
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function forgetSetupToken(): void {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* nothing stored */
  }
}

export interface SetupReply<T> {
  ok: boolean;
  msg: string;
  data?: T;
  completed: boolean;
  badToken: boolean;
}

function flags(obj: unknown): { completed: boolean; badToken: boolean } {
  const o = (obj ?? {}) as { completed?: unknown; badToken?: unknown };
  return { completed: o.completed === true, badToken: o.badToken === true };
}

async function toReply<S extends z.ZodType>(
  pending: Promise<Msg<unknown>>,
  schema?: S,
): Promise<SetupReply<z.infer<S>>> {
  const msg = await pending;
  if (!msg.success) return { ok: false, msg: msg.msg ?? '', ...flags(msg.obj) };
  if (!schema) return { ok: true, msg: msg.msg ?? '', completed: false, badToken: false };
  const parsed = schema.safeParse(msg.obj);
  if (!parsed.success) {
    return { ok: false, msg: 'unexpected server reply', completed: false, badToken: false };
  }
  return { ok: true, msg: msg.msg ?? '', data: parsed.data, completed: false, badToken: false };
}

export function setupPost<S extends z.ZodType>(
  token: string,
  path: string,
  body: unknown,
  schema?: S,
): Promise<SetupReply<z.infer<S>>> {
  return toReply(
    HttpUtil.post(`/setup/api/${path}`, body ?? {}, {
      headers: { [TOKEN_HEADER]: token, 'Content-Type': 'application/json' },
      silent: true,
    }),
    schema,
  );
}

export function setupGet<S extends z.ZodType>(
  token: string,
  path: string,
  schema?: S,
): Promise<SetupReply<z.infer<S>>> {
  return toReply(
    HttpUtil.get(`/setup/api/${path}`, undefined, {
      headers: { [TOKEN_HEADER]: token },
      silent: true,
    }),
    schema,
  );
}
