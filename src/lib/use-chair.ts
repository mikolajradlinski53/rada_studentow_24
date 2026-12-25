'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { broadcastPush } from '@/lib/push-client';
import { confirmEarlyEnd, failed } from '@/lib/notify';
import { settleMotionVote } from '@/lib/motions';
import type { LiveSessionData } from '@/lib/use-live-session';
import type { Amendment } from '@/lib/use-amendments';
import type { AgendaItem, VoteType } from '@/types/database';

/** What the person running a sitting can do; shared by the live page and the chair's screen. */
export function useChair(sessionId: string, live: LiveSessionData, reloadAmendments: () => Promise<void>) {
  const supabase = createClient();
  const { activeVote, closedVotes, presentCount, refetch } = live;

  // One action at a time: a second tap on slow wi-fi must not send it twice.
  const [busy, setBusy] = useState(false);
  const once = (action: () => Promise<void>) => async () => {
    if (busy) return;
    setBusy(true);
    try { await action(); } finally { setBusy(false); }
  };

  const isChair =
    live.isPlatformAdmin ||
    live.myMandate?.role === 'chair' ||
    live.myMandate?.role === 'admin' ||
    (!!live.session?.chaired_by && live.session.chaired_by === live.myMandate?.profile_id);

  // Current agenda item: starting one completes the previous (projector + highlight follow).
  const setItemStatus = async (item: AgendaItem, status: 'in_progress' | 'completed') => {
    if (status === 'in_progress') {
      const { error: e1 } = await supabase.from('agenda_items').update({ status: 'completed' })
        .eq('session_id', sessionId).eq('status', 'in_progress').neq('id', item.id);
      if (failed(e1, 'Nie udało się zakończyć poprzedniego punktu.')) return;
    }
    const at = new Date().toISOString();
    const { error } = await supabase.from('agenda_items')
      .update(status === 'in_progress' ? { status, started_at: at } : { status, ended_at: at }).eq('id', item.id);
    if (failed(error, 'Nie udało się zmienić punktu porządku obrad.')) return;
    void refetch();
  };

  const openVote = async (item: AgendaItem, voteType: VoteType, kind: 'motion' | 'opinion' = 'motion') => {
    // A second vote on the same item is legitimate only as a deliberate re-vote.
    if (closedVotes.some((v) => v.agenda_item_id === item.id && !v.amendment_id && !v.floor_request_id)
      && !confirm('Ten punkt był już głosowany. Otworzyć ponowne głosowanie (reasumpcja)?')) return;
    const { data: created, error } = await supabase.from('votes').insert({
      session_id: sessionId,
      agenda_item_id: item.id,
      title: `${kind === 'opinion' ? 'Opinia' : 'Głosowanie'}: ${item.title}`,
      vote_type: voteType,
      vote_kind: kind,
      question: item.vote_question ?? null,
      status: 'open',
      opened_at: new Date().toISOString(),
    }).select('id').single();
    if (failed(error, error?.message?.includes('vote_type_mismatch') ? 'Ten punkt ma ustalony inny rodzaj głosowania (jawne/tajne).'
      : error?.message?.includes('amendments_first') ? 'Najpierw rozstrzygnij zgłoszone poprawki do tego punktu.'
      : error?.message?.includes('votes_one_open') ? 'Trwa już inne głosowanie.' : 'Nie udało się otworzyć głosowania.')) { void reloadAmendments(); return; }
    if (item.status !== 'in_progress') await setItemStatus(item, 'in_progress');
    if (created) {
      await supabase.rpc('log_audit', { p_action: 'vote.opened', p_target_type: 'vote', p_target_id: created.id, p_metadata: { vote_type: voteType } });
      broadcastPush('vote_opened', created.id);
    }
    void refetch();
  };

  const openAmendmentVote = async (item: AgendaItem, a: Amendment, type: VoteType) => {
    const { data: voteId, error } = await supabase.rpc('open_amendment_vote', { p_id: a.id, p_type: type });
    if (failed(error, error?.message?.includes('text_changed') ? 'Ten fragment projektu już się zmienił. Pomiń tę poprawkę albo zgłoś nową.'
      : error?.message?.includes('votes_one_open') ? 'Trwa już inne głosowanie.'
      : error?.message?.includes('wrong_step') ? 'Ta poprawka jest już rozstrzygnięta.' : 'Nie udało się otworzyć głosowania.')) { void reloadAmendments(); return; }
    if (item.status !== 'in_progress') await setItemStatus(item, 'in_progress');
    broadcastPush('vote_opened', voteId as string);
    void refetch();
  };

  const closeVote = async () => {
    if (!activeVote || !confirmEarlyEnd(activeVote, presentCount)) return;
    const { error } = await supabase.rpc('tally_vote', { p_vote_id: activeVote.id });
    if (failed(error, 'Nie udało się zamknąć głosowania.')) return;
    await supabase.rpc('log_audit', { p_action: 'vote.closed', p_target_type: 'vote', p_target_id: activeVote.id, p_metadata: {} });
    // Procedural vote on a formal motion: passed -> enact (e.g. start the break), else reject.
    await settleMotionVote(supabase, sessionId, activeVote.id);
    void refetch();
  };

  const closeSession = async () => {
    if (!confirm('Zamknąć posiedzenie?')) return;
    const { error } = await supabase.from('sessions')
      .update({ status: 'protocol_pending', closed_at: new Date().toISOString() })
      .eq('id', sessionId);
    if (failed(error, error?.message?.includes('results_not_announced')
      ? 'Wyniki części głosowań czekają na ogłoszenie przez Komisję Skrutacyjną. Zamknij posiedzenie po ogłoszeniu.'
      : error?.message?.includes('vote_still_open') ? 'Trwa głosowanie. Najpierw je zakończ.'
      : 'Nie udało się zamknąć posiedzenia.')) return;
    await supabase.rpc('log_audit', { p_action: 'session.closed', p_target_type: 'session', p_target_id: sessionId, p_metadata: {} });
    void refetch();
  };

  return { busy, once, isChair, setItemStatus, openVote, openAmendmentVote, closeVote, closeSession };
}

/**
 * Komisja Skrutacyjna of this sitting (or the KR when none is appointed) sees
 * and announces results - decided by the DB (migration 044), not by role.
 */
export function useSessionAuditor(sessionId: string, pendingCount: number) {
  const [isAuditor, setIsAuditor] = useState(false);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    createClient().rpc('user_is_session_auditor', { p_session_id: sessionId })
      .then(({ data }) => { if (live) setIsAuditor(data === true); });
    return () => { live = false; };
    // Re-checked when a result starts waiting (the committee may have changed meanwhile).
  }, [sessionId, pendingCount]);
  return isAuditor;
}
