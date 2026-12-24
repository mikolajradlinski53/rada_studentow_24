import { notFound } from 'next/navigation';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { loadProtocolData } from '@/lib/protocol-data';
import { voteLines } from '@/lib/protocol';
import { aiEnabled, aiProcessor, transcribeEnabled, transcribeProcessor } from '@/lib/ai-config';
import { ProtocolEditor, type ItemFacts } from './protocol-editor';

export default async function ProtocolPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  const supabase = await createServerSupabase();

  const [{ data: session }, { data: protocol, error: protocolError }, { data: canEdit }] = await Promise.all([
    supabase.from('sessions').select('title, status').eq('id', id).eq('organ_id', ctx.organId).maybeSingle(),
    supabase.from('protocols').select('body, status, generated_at').eq('session_id', id).maybeSingle(),
    // Same rule as the DB: admin/chair of the term, the sitting's chair or protokolant.
    supabase.rpc('user_can_write_protocol', { p_session_id: id }),
  ]);
  if (!session) notFound();

  // What the protokolant writes notes against: each item with its hard facts.
  let items: ItemFacts[] = [];
  if (canEdit) {
    const data = await loadProtocolData(supabase, id, ctx.organId).catch((e) => { console.error(e); return undefined; });
    // An editor without the saved text or votes invites writing over them.
    if (data === undefined || protocolError) {
      return (
        <div role="alert" className="rounded-2xl border border-dashed border-zinc-800 px-6 py-12 text-center">
          <p className="text-[15px] text-zinc-300">Nie udało się wczytać protokołu</p>
          <p className="mt-1 text-[13px] text-zinc-500">Nic nie zginęło. Odśwież stronę za chwilę.</p>
        </div>
      );
    }
    items = (data?.items ?? []).map((i) => ({
      id: i.id,
      title: i.title,
      notes: i.notes ?? '',
      speakers: i.speakers,
      facts: [
        ...i.votes.flatMap((v) => voteLines(v).slice(0, v.election ? undefined : 2)),
        ...i.resolutions.map((r) => `Podjęto: ${r.signature}`),
      ].map((l) => l.replace(/\*\*|_/g, '')),
    }));
  }

  return (
    <ProtocolEditor
      org={org}
      sessionId={id}
      sessionTitle={session.title}
      sessionLive={session.status === 'in_progress'}
      canEdit={canEdit === true}
      items={items}
      initialBody={protocol?.body ?? null}
      initialStatus={protocol?.status ?? 'draft'}
      generatedAt={protocol?.generated_at ?? null}
      aiEnabled={aiEnabled()}
      transcribeEnabled={transcribeEnabled()}
      aiProcessor={aiProcessor()}
      transcribeProcessor={transcribeProcessor()}
      orgId={ctx.org.id}
    />
  );
}
