import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';

/** What happens now, for the public stream page. Same for everyone, so the CDN answers most viewers. */
export async function GET(_request: Request, { params }: { params: Promise<{ org: string; id: string }> }) {
  const { id } = await params;
  // No cookies: a signed-in viewer must not put anything personal in the shared copy.
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const { data, error } = await supabase.rpc('broadcast_state', { p_session_id: id });
  if (error || !data) return Response.json({ error: 'Nie znaleziono' }, { status: error ? 502 : 404, headers: { 'Cache-Control': 'no-store' } });
  return Response.json(data, { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=5, stale-while-revalidate=10' } });
}
