import type { AuthResponse } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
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
  onAuthLost: (fn: () => void) => {
    authLostHandler = fn;
  },
};

async function parse<T>(res: Response): Promise<T> {
  const text = res.status === 204 ? '' : await res.text();
  let body: { code?: string; message?: string | string[] } | undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    const message = Array.isArray(body?.message) ? body.message.join('; ') : (body?.message ?? res.statusText);
    const code = body?.code ?? (res.status === 400 ? 'VALIDATION' : res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`);
    throw new ApiError(res.status, code, message);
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

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const send = () =>
    fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

  let res = await send();
  if (res.status === 401 && !path.startsWith('/auth/')) {
    try {
      await refreshSession();
    } catch {
      accessToken = null;
      authLostHandler?.();
      return parse<T>(res);
    }
    res = await send();
  }
  return parse<T>(res);
}

export const http = {
  get: <T>(path: string) => api<T>(path),
  post: <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body }),
  patch: <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body }),
  del: <T = void>(path: string, body?: unknown) => api<T>(path, { method: 'DELETE', body }),
};
