'use client';

import { auditHint } from '@/lib/audit-labels';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { toCsv, downloadCsv } from '@/lib/csv';
import { failed } from '@/lib/notify';
import { plDayBoundsISO, plInputs, plStamp } from '@/lib/dates';
import { Download } from 'lucide-react';

type Row = { created_at: string; action: string; metadata: Record<string, unknown> | null; actor: { full_name?: string } | null };

export function ExportCsvButton({
  orgId, action, from, to, actionLabels,
}: {
  orgId: string;
  action?: string;
  from?: string;
  to?: string;
  actionLabels: Record<string, string>;
}) {
  const supabase = createClient();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    // The API hands out at most 1000 rows at a time.
    const PAGE = 1000;
    const data: Row[] = [];
    for (let at = 0; ; at += PAGE) {
      let q = supabase
        .from('audit_log')
        .select('created_at, action, metadata, actor:profiles(full_name)')
        .eq('org_id', orgId);
      if (action) q = q.eq('action', action);
      if (from) q = q.gte('created_at', plDayBoundsISO(from, 'start'));
      if (to) q = q.lte('created_at', plDayBoundsISO(to, 'end'));
      const { data: page, error } = await q.order('created_at', { ascending: false }).order('id').range(at, at + PAGE - 1);
      // Half a log looks like a whole one: better no file at all.
      if (failed(error, 'Nie udało się pobrać rejestru.')) { setBusy(false); return; }
      data.push(...((page as unknown as Row[]) ?? []));
      if ((page?.length ?? 0) < PAGE) break;
    }

    const rows: (string | number)[][] = [['Data', 'Osoba', 'Akcja', 'Szczegóły']];
    for (const l of data) {
      const hint = auditHint(l.metadata) ?? (typeof l.metadata?.kind === 'string' ? l.metadata.kind : '');
      rows.push([
        plStamp(l.created_at),
        l.actor?.full_name ?? (typeof l.metadata?.by === 'string' ? l.metadata.by : ''),
        actionLabels[l.action] ?? l.action,
        hint ?? '',
      ]);
    }

    downloadCsv(`audyt-${plInputs(new Date()).date}.csv`, toCsv(rows));
    setBusy(false);
  };

  return (
    <button onClick={run} disabled={busy}
      className="press flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-sm font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-50">
      <Download className="h-4 w-4" />
      {busy ? 'Eksport…' : 'Eksport CSV'}
    </button>
  );
}
