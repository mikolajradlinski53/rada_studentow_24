import { NextResponse } from 'next/server';
import { createServerSupabase } from '@/lib/supabase/server';
import { whisperConfig } from '@/lib/ai-config';

export const runtime = 'nodejs';
export const maxDuration = 300;

// Transcription of a sitting recording through an OpenAI-compatible Whisper
// endpoint (Groq with GROQ_API_KEY, or a self-hosted server - lib/ai-config.ts).
// The browser uploads the file to the private "recordings" bucket first
// (migration 049): Vercel caps request bodies at ~4.5 MB, a few minutes of audio.
// This route reads it with the caller's rights, transcribes it, deletes it.
export async function POST(request: Request) {
  const cfg = whisperConfig();
  if (!cfg) {
    return NextResponse.json({ error: 'Transkrypcja niedostępna, administrator nie ustawił GROQ_API_KEY ani WHISPER_API_URL.' }, { status: 501 });
  }

  const supabase = await createServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Brak autoryzacji.' }, { status: 401 });

  const { sessionId, path } = (await request.json().catch(() => ({}))) as { sessionId?: string; path?: string };
  if (typeof sessionId !== 'string' || typeof path !== 'string' || path.split('/')[1] !== sessionId) {
    return NextResponse.json({ error: 'Niepoprawne dane wejściowe.' }, { status: 400 });
  }
  const { data: allowed } = await supabase.rpc('user_can_write_protocol', { p_session_id: sessionId });
  if (allowed !== true) return NextResponse.json({ error: 'Brak uprawnień.' }, { status: 403 });

  const { data: file, error: dlErr } = await supabase.storage.from('recordings').download(path);
  if (dlErr || !file) return NextResponse.json({ error: 'Nie znaleziono nagrania.' }, { status: 404 });

  const wForm = new FormData();
  wForm.append('file', file, path.split('/').pop() || 'nagranie.webm');
  wForm.append('model', cfg.model);
  wForm.append('language', 'pl');
  wForm.append('response_format', 'text');

  const headers: Record<string, string> = {};
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;

  try {
    const resp = await fetch(cfg.url, { method: 'POST', headers, body: wForm });
    if (!resp.ok) {
      const detail = (await resp.text()).slice(0, 300);
      return NextResponse.json({ error: `Błąd transkrypcji (${resp.status}). ${detail}` }, { status: 502 });
    }
    return NextResponse.json({ text: (await resp.text()).trim() });
  } catch {
    return NextResponse.json({ error: 'Nie udało się połączyć z serwerem transkrypcji.' }, { status: 502 });
  } finally {
    // The recording isn't kept: only its transcript goes into the protocol.
    await supabase.storage.from('recordings').remove([path]);
  }
}
