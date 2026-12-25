'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { broadcastPush } from '@/lib/push-client';
import { failed } from '@/lib/notify';

export function StartSessionButtonClient({ sessionId, org, waitingForKr = 0, stay }: { sessionId: string; org: string; waitingForKr?: number; /** Instead of going to the live page. */ stay?: () => void }) {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleStart = async () => {
    if (!confirm(waitingForKr
      ? `${waitingForKr === 1 ? '1 punkt nie został zaakceptowany' : `Punkty bez akceptacji: ${waitingForKr}`} przez Komisję Rewizyjną. Radni ich nie zobaczą i nie da się nad nimi głosować. Otworzyć posiedzenie mimo to?`
      : 'Czy chcesz otworzyć posiedzenie? Radni będą mogli potwierdzać obecność.')) return;

    setLoading(true);
    const supabase = createClient();

    const { error } = await supabase
      .from('sessions')
      .update({ status: 'in_progress', opened_at: new Date().toISOString() })
      .eq('id', sessionId);
    if (failed(error, 'Nie udało się otworzyć posiedzenia.')) { setLoading(false); return; }
    await supabase.rpc('log_audit', { p_action: 'session.opened', p_target_type: 'session', p_target_id: sessionId, p_metadata: {} });
    broadcastPush('session_opened', sessionId);

    if (stay) stay();
    else router.push(`/${org}/sessions/${sessionId}/live`);
  };

  return (
    <button
      onClick={handleStart}
      disabled={loading}
      className="press flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-[15px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 sm:w-auto"
    >
      {loading ? 'Otwieranie…' : 'Otwórz posiedzenie'}
    </button>
  );
}
