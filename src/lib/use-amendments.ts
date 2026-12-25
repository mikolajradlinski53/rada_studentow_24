'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { subscribeTopic } from '@/lib/realtime';

export type Amendment = {
  id: string; agenda_item_id: string; mandate_id: string; no: number; old_text: string; new_text: string; reason: string | null;
  status: 'proposed' | 'accepted' | 'rejected' | 'withdrawn' | 'skipped'; applied: boolean | null;
  mandate: { profile: { full_name: string | null } | null } | null;
};

/** Every amendment of a sitting, kept fresh. `onChange` runs after each reload. */
export function useAmendments(sessionId: string, onChange?: () => void) {
  const [list, setList] = useState<Amendment[]>([]);
  const seq = useRef(0);
  const changed = useRef(onChange);
  useEffect(() => { changed.current = onChange; });

  const reload = useCallback(async () => {
    if (!sessionId) return;
    const mine = ++seq.current;
    const { data, error } = await createClient().from('amendments')
      .select('id, agenda_item_id, mandate_id, no, old_text, new_text, reason, status, applied, mandate:mandates(profile:profiles(full_name)), item:agenda_items!inner(session_id)')
      .eq('item.session_id', sessionId).order('no');
    if (error || mine !== seq.current) return; // keep what is shown
    setList(data as unknown as Amendment[]);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    return subscribeTopic(createClient(), `amendments:${sessionId}`, () => { void reload(); changed.current?.(); }, () => { void reload(); });
  }, [sessionId, reload]);

  return { amendments: list, reload };
}
