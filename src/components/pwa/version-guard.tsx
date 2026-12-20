'use client';

import { useEffect } from 'react';

// What a tab opened before a deploy hits when it calls the new deployment:
// server actions and code chunks are content-hashed per build.
const STALE = /Server Action .* (was not found|not found on the server)|Failed to find Server Action|ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i;
const KEY = 'rada24-version-reload';

/**
 * After a deploy, a phone that kept the app open calls actions / chunks the
 * new build doesn't have ("Server Action … was not found"). Reload once onto
 * the new version instead of leaving a dead button; at most once a minute, so
 * a genuine bug can't loop.
 */
export function VersionGuard() {
  useEffect(() => {
    const handle = (reason: unknown) => {
      const msg = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? '');
      if (!STALE.test(msg)) return;
      try {
        const last = Number(sessionStorage.getItem(KEY) ?? 0);
        if (Date.now() - last < 60_000) return;
        sessionStorage.setItem(KEY, String(Date.now()));
      } catch { /* storage blocked: still reload once */ }
      window.location.reload();
    };
    const onRejection = (e: PromiseRejectionEvent) => handle(e.reason);
    const onError = (e: ErrorEvent) => handle(e.error ?? e.message);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('error', onError);
    return () => {
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('error', onError);
    };
  }, []);
  return null;
}
