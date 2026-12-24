import { NextResponse } from 'next/server';
import { getOrgContext } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { DOCX_MIME, defaultTemplate, docxResponse, templatePath, templateProblem } from '@/lib/resolution-docx';

export const runtime = 'nodejs';

/** The example to start from. Holds only field names, nothing about any organisation. */
export async function GET() {
  return docxResponse(defaultTemplate(), 'Szablon uchwały');
}

/** Checks a template by filling it in, then stores it. A broken file never replaces a working one. */
export async function POST(request: Request) {
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
  const form = await request.formData().catch(() => null);
  const slug = form?.get('org');
  const file = form?.get('file');
  if (typeof slug !== 'string' || !(file instanceof File)) return fail('Wybierz plik .docx.', 400);
  if (file.size > 4 * 1024 * 1024) return fail('Szablon może mieć najwyżej 4 MB.', 400);
  const ctx = await getOrgContext(slug);
  if (!ctx || ctx.role !== 'admin') return fail('Szablon może zmienić tylko administrator.', 403);

  const body = Buffer.from(await file.arrayBuffer());
  const problem = templateProblem(body);
  if (problem) return fail(problem, 422);

  const supabase = await createServerSupabase(); // the bucket's rules check the admin again
  const { error } = await supabase.storage.from('templates').upload(templatePath(ctx.org.id), body, { contentType: DOCX_MIME, upsert: true });
  if (error) { console.error('template upload', error); return fail('Nie udało się zapisać szablonu.', 500); }
  return NextResponse.json({ ok: true });
}
