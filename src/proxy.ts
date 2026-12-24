import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { safeNext } from '@/lib/safe-next';

const isDev = process.env.NODE_ENV === 'development';
const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;

/**
 * Only our own scripts run (the session cookie is readable by JS, so an injected
 * script could steal it), data goes only to us and Supabase, nobody can frame us.
 * Next puts the nonce on its scripts itself; that needs dynamic rendering, which
 * the root layout forces by reading x-nonce.
 */
function buildCsp(nonce: string) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'", // style={{…}} attributes
    "img-src 'self' data: blob: https:", // an org's logo may be any https URL
    "font-src 'self'",
    `connect-src 'self' ${SUPABASE} ${SUPABASE.replace(/^http/, 'ws')}${isDev ? ' ws:' : ''}`,
    'frame-src https://www.youtube.com',
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp(nonce);
  // Rebuilt after a session refresh, so the page sees the new cookies.
  const nextResponse = () => {
    const headers = new Headers(request.headers);
    headers.set('x-nonce', nonce);
    headers.set('Content-Security-Policy', csp);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set('Content-Security-Policy', csp);
    return response;
  };
  let supabaseResponse = nextResponse();

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = nextResponse();
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Redirect unauthenticated users to login (except public routes)
  const isPublicRoute =
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/auth/callback' ||
    // One-time Komisja Skrutacyjna link: signs in on a tap (the token is the credential).
    request.nextUrl.pathname === '/wejscie' ||
    request.nextUrl.pathname.startsWith('/public') ||
    // Cron routes authenticate with CRON_SECRET themselves.
    request.nextUrl.pathname.startsWith('/api/cron/') ||
    // Calendar feed: calendar apps send no cookies; the URL token is the credential.
    request.nextUrl.pathname.startsWith('/api/calendar/') ||
    // Public resolution registry, transmission, portal, petitions: /{orgSlug}/rejestr|transmisja|portal|petycje[/...]
    /^\/[^/]+\/(rejestr|transmisja|portal|petycje)(\/|$)/.test(request.nextUrl.pathname);

  // Cookies refreshed (or cleared) above have to travel with a redirect too.
  const redirect = (path: string) => {
    const response = NextResponse.redirect(new URL(path, request.nextUrl));
    supabaseResponse.cookies.getAll().forEach((c) => response.cookies.set(c));
    return response;
  };

  if (!user && !isPublicRoute) {
    // Back to the page from the notification or calendar after signing in.
    const { pathname, searchParams } = request.nextUrl;
    const query = new URLSearchParams(searchParams);
    query.delete('_rsc');
    const target = safeNext(`${pathname}${query.size ? `?${query}` : ''}`);
    return redirect(target === '/' || pathname.startsWith('/api/') ? '/login' : `/login?next=${encodeURIComponent(target)}`);
  }

  // Redirect authenticated users away from login (root resolves their default org)
  if (user && request.nextUrl.pathname === '/login') {
    return redirect(safeNext(request.nextUrl.searchParams.get('next')));
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // PWA files (service worker, manifest, offline page, icons) must load without a session.
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|offline\\.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
