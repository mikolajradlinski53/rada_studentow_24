import { format } from 'date-fns';
import { pl } from 'date-fns/locale';
import { PL_TZ } from '@/lib/dates';
import { createServerSupabase } from '@/lib/supabase/server';
import { defaultTemplate, docxResponse, fillTemplate, templatePath } from '@/lib/resolution-docx';

export const runtime = 'nodejs';

type Row = {
  signature: string; title: string; body: string; legal_basis: string | null; signed_at: string | null;
  title_en: string | null; body_en: string | null; legal_basis_en: string | null;
  signer: { full_name: string | null } | null; term: { label: string } | null;
  session: { title: string; scheduled_at: string; organ: { name: string; org: { id: string; name: string } } };
};

/** The resolution as a Word file, in the organisation's own template if there is one. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new Response('Brak autoryzacji', { status: 401 });
  const { data } = await supabase.from('resolutions')
    .select('signature, title, body, legal_basis, signed_at, title_en, body_en, legal_basis_en, signer:profiles!resolutions_signed_by_fkey(full_name), term:terms(label), session:sessions!inner(title, scheduled_at, organ:organs!inner(name, org:organizations!inner(id, name)))')
    .eq('id', id).maybeSingle();
  if (!data) return new Response('Nie znaleziono', { status: 404 });
  const r = data as unknown as Row;

  // "No own template" and "couldn't read it" differ: never hand out a wrong-looking document silently.
  const orgId = r.session.organ.org.id;
  const { data: files, error: listError } = await supabase.storage.from('templates').list(orgId);
  if (listError) return new Response('Nie udało się odczytać szablonu. Spróbuj ponownie.', { status: 502 });
  let template = defaultTemplate();
  if (files.some((f) => templatePath(orgId).endsWith(`/${f.name}`))) {
    const { data: file, error } = await supabase.storage.from('templates').download(templatePath(orgId));
    if (error || !file) return new Response('Nie udało się odczytać szablonu. Spróbuj ponownie.', { status: 502 });
    template = Buffer.from(await file.arrayBuffer());
  }

  return docxResponse(fillTemplate(template, {
    sygnatura: r.signature, tytul: r.title, podstawa_prawna: r.legal_basis ?? '', tresc: r.body,
    data: format(new Date(r.signed_at ?? r.session.scheduled_at), 'd MMMM yyyy', { locale: pl, in: PL_TZ }),
    podpis: r.signer?.full_name ?? '', organ: r.session.organ.name, organizacja: r.session.organ.org.name,
    kadencja: r.term?.label ?? '', posiedzenie: r.session.title,
    tytul_en: r.title_en ?? '', podstawa_prawna_en: r.legal_basis_en ?? '', tresc_en: r.body_en ?? '',
  }), r.signature);
}
