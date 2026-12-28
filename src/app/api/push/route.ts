import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { plLong } from '@/lib/dates';
import { sendPush, pushConfigured, type PushPayload } from '@/lib/push-server';

export const runtime = 'nodejs';

// Web Push broadcast to the organ's members' devices (PWA notifications).
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY  — `npx web-push generate-vapid-keys`
//   VAPID_SUBJECT  mailto: contact the push services can reach (optional)
// The chair's client calls this right after opening a vote / session. Who may
// broadcast, dedupe and recipient selection all live in the
// claim_push_broadcast RPC (migration 014) — this route only signs and sends.
type PushEvent = 'vote_opened' | 'session_opened' | 'session_changed' | 'session_cancelled' | 'poll_opened' | 'agenda_review' | 'agenda_reviewed' | 'rsvp_nudge';
const EVENTS: PushEvent[] = ['vote_opened', 'session_opened', 'session_changed', 'session_cancelled', 'poll_opened', 'agenda_review', 'agenda_reviewed', 'rsvp_nudge'];

type Payload = PushPayload & { ttl?: number };

export async function POST(request: Request) {
  if (!pushConfigured()) {
    return NextResponse.json({ error: 'Powiadomienia push nie są skonfigurowane (VAPID).' }, { status: 501 });
  }

  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Brak autoryzacji.' }, { status: 401 });

  const { event, id } = (await request.json().catch(() => ({}))) as { event?: PushEvent; id?: string };
  if (!event || !EVENTS.includes(event) || typeof id !== 'string') {
    return NextResponse.json({ error: 'Niepoprawne dane wejściowe.' }, { status: 400 });
  }

  const payload = await buildPayload(supabase, event, id);
  if (!payload) return NextResponse.json({ error: 'Nie znaleziono.' }, { status: 404 });

  const { data: targets, error } = event === 'rsvp_nudge'
    ? await supabase.rpc('claim_rsvp_nudge', { p_session_id: id }) // only those without an answer, every 12 h (migration 067)
    : await supabase.rpc('claim_push_broadcast', { p_event: event, p_target_id: id });
  if (error?.message.includes('nudge_too_soon')) return NextResponse.json({ error: 'Za wcześnie na kolejne przypomnienie.' }, { status: 429 });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const subs = (targets as { sub_endpoint: string; sub_p256dh: string; sub_auth: string }[] | null) ?? [];
  if (!subs.length) return NextResponse.json({ sent: 0 });

  const { sent, failed, gone } = await sendPush(
    subs.map((s) => ({ endpoint: s.sub_endpoint, p256dh: s.sub_p256dh, auth: s.sub_auth })),
    payload,
    // A vote in the room is only actionable for a few minutes; one by circulation until its deadline.
    event === 'vote_opened' ? payload.ttl ?? 600 : event === 'session_changed' || event === 'session_cancelled' || event === 'rsvp_nudge' ? 24 * 3600 : 3600
  );
  // 404/410 = the device unsubscribed or the browser dropped it -> forget it.
  if (gone.length) await supabase.rpc('prune_push_subscriptions', { p_endpoints: gone });

  return NextResponse.json({ sent, failed });
}

async function buildPayload(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  event: PushEvent,
  id: string
): Promise<Payload | null> {
  // Komisja Rewizyjna approves the agenda (migration 048).
  if (event === 'agenda_review' || event === 'agenda_reviewed') {
    const { data: item } = await supabase
      .from('agenda_items')
      .select('title, approval_status, approval_note, session_id, session:sessions(title, organ:organs(org:organizations(slug)))')
      .eq('id', id).maybeSingle();
    if (!item) return null;
    const sess = (item as unknown as { session?: { title?: string; organ?: { org?: { slug?: string } } } }).session;
    const slug = sess?.organ?.org?.slug;
    if (!slug) return null;
    if (event === 'agenda_review') {
      return {
        title: '📝 Punkt porządku obrad do akceptacji',
        body: `${item.title}
${sess?.title ?? ''}`,
        url: `/${slug}/review`,
        tag: `agenda-review-${item.session_id}`, // one notification per sitting, replaced by the latest
      };
    }
    const ok = item.approval_status === 'approved';
    return {
      title: ok ? '✅ KR zaakceptowała punkt' : '↩️ KR odrzuciła punkt',
      body: `${item.title}${!ok && item.approval_note ? `
Uwaga: ${item.approval_note}` : ''}`,
      url: `/${slug}/sessions/${item.session_id}`,
      tag: `agenda-reviewed-${id}`,
    };
  }

  if (event === 'poll_opened') {
    const { data: poll } = await supabase
      .from('polls').select('title, options:poll_options!poll_options_poll_id_fkey(starts_at), term:terms(organ:organs(org:organizations(slug)))').eq('id', id).maybeSingle();
    if (!poll) return null;
    const slug = (poll as { term?: { organ?: { org?: { slug?: string } } } }).term?.organ?.org?.slug;
    return {
      title: (poll.options as { starts_at: string | null }[]).some((o) => o.starts_at) ? '📅 Kiedy możesz przyjść?' : '📊 Nowa ankieta',
      body: poll.title,
      url: slug ? `/${slug}/polls` : '/',
      tag: `poll-${id}`,
    };
  }

  let sessionId = id;
  let vote: { title: string; vote_kind: string | null; vote_type: string; closes_at: string | null } | null = null;

  if (event === 'vote_opened') {
    const { data } = await supabase
      .from('votes').select('session_id, title, vote_kind, vote_type, closes_at').eq('id', id).maybeSingle();
    if (!data) return null;
    sessionId = data.session_id;
    vote = data;
  }

  const { data: session } = await supabase
    .from('sessions')
    .select('title, kind, scheduled_at, location, cancel_reason, organ:organs(org:organizations(slug))')
    .eq('id', sessionId)
    .maybeSingle();
  if (!session) return null;

  const slug = (session as { organ?: { org?: { slug?: string } } }).organ?.org?.slug;
  if (!slug) return null;
  const circular = (session as { kind?: string }).kind === 'circular';
  const url = circular ? `/${slug}/circular/${sessionId}` : `/${slug}/sessions/${sessionId}/live`;

  if (vote) {
    if (circular && vote.closes_at) {
      const end = new Date(vote.closes_at);
      return {
        title: '🗳️ Głosowanie obiegowe',
        body: `w sprawie ${session.title}\nZagłosuj do: ${plLong(end)}`,
        url,
        tag: `vote-${id}`,
        ttl: Math.max(600, Math.floor((end.getTime() - Date.now()) / 1000)),
      };
    }
    const election = vote.vote_kind === 'election';
    return {
      title: election ? '🗳️ Wybory otwarte' : `🗳️ Głosowanie ${vote.vote_type === 'secret' ? 'tajne' : 'jawne'} otwarte`,
      body: `${vote.title.replace(/^(Głosowanie|Wybory):\s*/i, '')}\n${session.title}`,
      url,
      tag: `vote-${id}`,
    };
  }

  // The same tag: a later change replaces the earlier notice on the phone.
  if (event === 'session_changed' || event === 'session_cancelled') {
    const off = event === 'session_cancelled';
    const when = plLong(new Date(session.scheduled_at));
    return {
      title: off ? '❌ Posiedzenie odwołane' : '📅 Zmiana posiedzenia',
      body: `${session.title}\n${when}${off ? (session.cancel_reason ? `\nPowód: ${session.cancel_reason}` : '') : session.location ? `, ${session.location}` : ''}`,
      url: `/${slug}/sessions/${sessionId}`,
      tag: `session-plan-${sessionId}`,
    };
  }

  if (event === 'rsvp_nudge') {
    return {
      title: '👋 Będziesz na posiedzeniu?',
      body: `${session.title}\n${plLong(new Date(session.scheduled_at))}\nOdpowiedz w aplikacji: będę albo nie będę.`,
      url: `/${slug}/sessions/${sessionId}`,
      tag: `rsvp-${sessionId}`,
    };
  }

  return {
    title: '🔔 Posiedzenie rozpoczęte',
    body: `${session.title}, potwierdź obecność`,
    url,
    tag: `session-${id}`,
  };
}
