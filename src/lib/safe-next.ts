/**
 * A redirect target from the URL, kept on this site: a plain path only.
 * "//evil.com", "/\evil.com" or "@evil.com" (appended to the origin) would
 * leave the app - an open redirect right after signing in.
 */
export function safeNext(next: string | null | undefined, fallback = '/'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback;
  return next;
}
