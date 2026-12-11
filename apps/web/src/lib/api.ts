import type { AuthResponse } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Extra fields from the error body, e.g. `retryAfter` for a locked account. */
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let authLostHandler: (() => void) | null = null;

export const session = {
  set: (token: string) => {
    accessToken = token;
  },
  clear: () => {
    accessToken = null;
  },
  token: () => accessToken,
  onAuthLost: (fn: () => void) => {
    authLostHandler = fn;
  },
};

async function parse<T>(res: Response): Promise<T> {
  const text = res.status === 204 ? '' : await res.text();
  let body: ({ code?: string; message?: string | string[] } & Record<string, unknown>) | undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    const message = Array.isArray(body?.message) ? body.message.join('; ') : (body?.message ?? res.statusText);
    const code = body?.code ?? (res.status === 400 ? 'VALIDATION' : res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`);
    throw new ApiError(res.status, code, message, body ?? {});
  }
  return body as T;
}

let refreshing: Promise<AuthResponse> | null = null;

/** Single-flight: concurrent callers share one rotation so the server never sees a stale token twice. */
export function refreshSession(): Promise<AuthResponse> {
  refreshing ??= (async () => {
    try {
      const res = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
      const data = await parse<AuthResponse>(res);
      accessToken = data.accessToken;
      return data;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Sends a request with the access token, refreshing it once on 401. */
async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = () =>
    fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    });
  const res = await send();
  if (res.status !== 401 || path.startsWith('/auth/')) return res;
  try {
    await refreshSession();
  } catch {
    accessToken = null;
    authLostHandler?.();
    return res;
  }
  return send();
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await authedFetch(path, {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return parse<T>(res);
}

/** Multipart upload; the browser sets the boundary header. */
export async function upload<T>(path: string, form: FormData): Promise<T> {
  return parse<T>(await authedFetch(path, { method: 'POST', body: form }));
}

/** Downloads a protected file with the Bearer token (files have no public URL). */
export async function fetchBlob(path: string): Promise<Blob> {
  const res = await authedFetch(path);
  if (!res.ok) await parse(res);
  return res.blob();
}

export const http = {
  get: <T>(path: string) => api<T>(path),
  post: <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body }),
  del: <T = void>(path: string, body?: unknown) => api<T>(path, { method: 'DELETE', body }),
};
