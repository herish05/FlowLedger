'use client';

import { ApiError } from './api';

/**
 * Download a file from the API (PDF/CSV) with the session cookie, then save it with a proper filename.
 * Uses fetch + blob so an expired session or an error shows a message instead of a JSON page.
 */
export async function downloadFile(path: string, fallbackName: string, query?: Record<string, string | number | undefined | null>): Promise<void> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  const qs = params.toString();
  const url = `/api/v1${path.startsWith('/') ? path : `/${path}`}${qs ? `?${qs}` : ''}`;
  let res = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (res.status === 401 && !path.startsWith('/portal/')) {
    const refreshed = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'flowledger' } });
    if (refreshed.ok) res = await fetch(url, { credentials: 'include', cache: 'no-store' });
  }
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, 'INTERNAL', message);
  }
  const disposition = res.headers.get('content-disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
