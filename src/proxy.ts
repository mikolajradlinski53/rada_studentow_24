import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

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
          supabaseResponse = NextResponse.next({ request });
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
    // Public resolution registry + transmission: /{orgSlug}/rejestr|transmisja[/...]
    /^\/[^/]+\/(rejestr|transmisja)(\/|$)/.test(request.nextUrl.pathname);

  if (!user && !isPublicRoute) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // Redirect authenticated users away from login (root resolves their default org)
  if (user && request.nextUrl.pathname === '/login') {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // PWA files (service worker, manifest, offline page, icons) must load without a session.
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.webmanifest|offline\\.html|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
