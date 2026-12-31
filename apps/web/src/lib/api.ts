'use client';

import type { ErrorCode } from '@flowledger/contracts';
import { t, tx } from './i18n/translate';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode | 'NETWORK',
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field errors from VALIDATION_FAILED responses. */
  get fieldErrors(): Record<string, string> {
    if (this.code !== 'VALIDATION_FAILED' || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const d of this.details as { path: string; message: string }[]) out[d.path] ??= d.message;
    return out;
  }
}

const BASE = '/api/v1';

let refreshing: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${BASE}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-Requested-With': 'flowledger' },
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  /** Do not redirect to /login on 401 (used by public pages and the session probe). */
  noRedirect?: boolean;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = `${BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (method !== 'GET') headers['X-Requested-With'] = 'flowledger';
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(buildUrl(path, opts.query), {
    method,
    headers,
    credentials: 'include',
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    cache: 'no-store',
  });
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res: Response;
  try {
    res = await send(path, opts);
    // Portal calls use their own cookie: never try the staff refresh for them.
    if (res.status === 401 && !path.startsWith('/auth/') && !path.startsWith('/portal/')) {
      if (await refreshSession()) res = await send(path, opts);
    }
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach FlowLedger. Check your internet connection and try again.');
  }

  if (res.status === 401 && !opts.noRedirect && !path.startsWith('/portal/') && typeof window !== 'undefined') {
    const here = window.location.pathname;
    const publicPage = ['/login', '/register', '/ack/', '/s/', '/t/', '/portal', '/forgot-password', '/reset-password'].some((p) => here.startsWith(p));
    if (!publicPage) {
      window.location.assign(`/login?next=${encodeURIComponent(here + window.location.search)}`);
    }
  }

  const text = await res.text();
  const data: unknown = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const err = (data as { error?: { code?: ErrorCode; message?: string; details?: unknown } } | undefined)?.error;
    throw new ApiError(res.status, err?.code ?? 'INTERNAL', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    // The answer to an earlier try was lost, but that try did reach the server and was saved.
    if (e.code === 'IDEMPOTENCY_KEY_REUSED') {
      return t('Your first try was already saved, before you made these changes. Close this and check the record before adding it again.');
    }
    if (e.code === 'NETWORK') return t('Cannot reach FlowLedger. Check your internet connection and try again.');
    return tx(e.message);
  }
  if (e instanceof Error) return e.message;
  return t('Something went wrong');
}
