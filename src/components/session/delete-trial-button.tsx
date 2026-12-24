'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { failed } from '@/lib/notify';

/** A rehearsal leaves nothing behind (delete_trial_session, migration 054). */
export function DeleteTrialButton({ org, sessionId }: { org: string; sessionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    if (!confirm('Usunąć próbę razem z głosowaniami, obecnością i protokołem? Tego nie da się cofnąć.')) return;
    setBusy(true);
    const supabase = createClient();
    // Files first: once the sitting is gone nobody has the right to remove them.
    const { data: files } = await supabase.from('agenda_attachments')
      .select('file_url, item:agenda_items!inner(session_id)').eq('item.session_id', sessionId);
    if (files?.length) {
      const { error: filesError } = await supabase.storage.from('materials').remove(files.map((f) => f.file_url as string));
      if (failed(filesError, 'Nie udało się usunąć materiałów próby.')) { setBusy(false); return; }
    }
    const { error } = await supabase.rpc('delete_trial_session', { p_session_id: sessionId });
    if (failed(error, 'Nie udało się usunąć próby.')) { setBusy(false); return; }
    router.replace(`/${org}/sessions`);
    router.refresh();
  };

  return (
    <button onClick={remove} disabled={busy}
      className="press mt-8 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 text-[14px] font-medium text-zinc-300 hover:border-red-800 hover:text-red-400 disabled:opacity-50">
      <Trash2 className="h-4 w-4" /> {busy ? 'Usuwanie…' : 'Usuń próbę'}
    </button>
  );
}
