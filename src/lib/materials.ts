import { createClient } from '@/lib/supabase/client';
import type { AgendaAttachment } from '@/types/database';

export const MATERIALS_BUCKET = 'materials';
export const MAX_MATERIAL_BYTES = 50 * 1024 * 1024; // matches the bucket limit (migration 017)

/** Storage keys allow only a safe ASCII subset; the real name lives in the DB row. */
function safeKey(name: string) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .replace(/[^\w.\-]+/g, '_').replace(/_+/g, '_').slice(-120);
}

/** Uploads one file and attaches it to an agenda item; a file without its row is removed again. */
export async function uploadMaterial(
  file: File, { orgId, sessionId, itemId }: { orgId: string; sessionId: string; itemId: string },
): Promise<{ row: AgendaAttachment; error: null } | { row: null; error: string }> {
  if (file.size > MAX_MATERIAL_BYTES) return { row: null, error: `„${file.name}” ma ponad 50 MB.` };
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const path = `${orgId}/${sessionId}/${itemId}/${crypto.randomUUID().slice(0, 8)}-${safeKey(file.name)}`;
  const { error: upErr } = await supabase.storage.from(MATERIALS_BUCKET).upload(path, file, {
    contentType: file.type || undefined, upsert: false,
  });
  if (upErr) return { row: null, error: `Nie udało się wgrać „${file.name}”.` };
  const { data: row, error: rowErr } = await supabase.from('agenda_attachments').insert({
    agenda_item_id: itemId, file_name: file.name, file_url: path,
    file_type: file.type || null, file_size: file.size, uploaded_by: user?.id ?? null,
  }).select().single();
  if (rowErr || !row) {
    await supabase.storage.from(MATERIALS_BUCKET).remove([path]);
    return { row: null, error: `Nie udało się zapisać „${file.name}”.` };
  }
  return { row: row as AgendaAttachment, error: null };
}
