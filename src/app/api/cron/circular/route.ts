import { NextResponse } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase/admin';
import { circularPush, pushConfigured, sendPush } from '@/lib/push-server';

export const runtime = 'nodejs';

// Called by the database timer (circular_tick, migration 069) when a planned
// circular vote has opened: sends its notification. Needs no secret - it takes
// no input, does only what is already due, and each vote is claimed once.
export async function POST() {
  if (!pushConfigured()) return NextResponse.json({ skipped: 'push not configured' });
  const admin = createAdminSupabase();
  if (!admin) return NextResponse.json({ skipped: 'no service role key' });

  const { data: votes, error } = await admin.rpc('unannounced_circular_votes');
  if (error) {
    console.error('circular votes not read:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }

  let sent = 0;
  for (const v of (votes ?? []) as { vote_id: string; session_id: string; term_id: string; title: string; closes_at: string; slug: string }[]) {
    const { data: mandates, error: mandatesError } = await admin
      .from('mandates').select('profile_id').eq('term_id', v.term_id).eq('is_active', true);
    const { data: subs, error: subsError } = mandatesError ? { data: null, error: mandatesError } : await admin
      .from('push_subscriptions').select('endpoint, p256dh, auth').in('profile_id', (mandates ?? []).map((m) => m.profile_id));
    if (subsError) { console.error('circular recipients not read:', subsError); continue; } // the timer asks again

    const { data: claimed } = await admin.from('push_events')
      .upsert({ event: 'vote_opened', target_id: v.vote_id }, { onConflict: 'event,target_id', ignoreDuplicates: true })
      .select('event');
    if (!claimed?.length || !subs?.length) continue;

    const { ttl, ...payload } = circularPush({ slug: v.slug, sessionId: v.session_id, voteId: v.vote_id, title: v.title, closesAt: v.closes_at });
    const result = await sendPush(subs, payload, ttl);
    if (result.gone.length) await admin.from('push_subscriptions').delete().in('endpoint', result.gone);
    sent += result.sent;
  }
  return NextResponse.json({ sent });
}
