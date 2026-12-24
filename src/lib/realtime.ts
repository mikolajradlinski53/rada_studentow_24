import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Listen to a private Broadcast topic fed by DB triggers (migration 041):
 *   session:<id>, organ:<id>, comments:<id>, poll:<id>, rsvp:<id>
 * Access is checked once when joining (can_receive_topic), instead of the
 * database re-checking RLS for every subscriber on every change as
 * postgres_changes did. Returns the cleanup function for useEffect.
 *
 * Messages sent while a phone was offline or asleep are gone for good, so
 * `onResume` runs after every (re)join and when the network or the screen comes
 * back: reload the state there.
 */
export function subscribeTopic(
  supabase: SupabaseClient,
  topic: string,
  onMessage: (event: string, payload: { table?: string; op?: string; row?: Record<string, unknown> }) => void,
  onResume?: () => void,
): () => void {
  let closed = false;
  const channel = supabase.channel(topic, { config: { private: true } })
    .on('broadcast', { event: '*' }, (m) => onMessage(m.event, (m.payload ?? {}) as never));
  // Private topics need the user's token on the socket before joining.
  void supabase.realtime.setAuth().then(() => {
    if (!closed) channel.subscribe((status) => { if (status === 'SUBSCRIBED' && !closed) onResume?.(); });
  });
  const online = () => onResume?.();
  const visible = () => { if (document.visibilityState === 'visible') onResume?.(); };
  window.addEventListener('online', online);
  document.addEventListener('visibilitychange', visible);
  return () => {
    closed = true;
    window.removeEventListener('online', online);
    document.removeEventListener('visibilitychange', visible);
    void supabase.removeChannel(channel);
  };
}
