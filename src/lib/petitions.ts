import 'server-only';
import { cookies } from 'next/headers';
import { createServerSupabase } from '@/lib/supabase/server';

/** public_petitions() (migration 061). */
export type PublicPetition = {
  id: string; title: string; body: string; status: 'published' | 'answered'; answer: string | null; published_at: string;
  supports: number; supported: boolean; sitting: { id: string; title: string; at: string } | null;
};

/** Random id of this browser, set with its first support; says nothing about the person. */
const SUPPORT_COOKIE = 'rs24_poparcie';
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function supportToken() {
  const value = (await cookies()).get(SUPPORT_COOKIE)?.value;
  return value && UUID.test(value) ? value : null;
}

/** Server actions only (sets the cookie). */
export async function ensureSupportToken() {
  const token = (await supportToken()) ?? crypto.randomUUID();
  (await cookies()).set(SUPPORT_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 365 * 86_400,
  });
  return token;
}

/** null when the council has petitions switched off. */
export async function loadPetitions(slug: string, id?: string) {
  const token = await supportToken();
  const supabase = await createServerSupabase();
  const { data } = await supabase.rpc('public_petitions', { p_slug: slug, p_id: id ?? null, p_token: token });
  return data as { name: string; petitions: PublicPetition[] } | null;
}

/** 1 osoba popiera, 2 osoby popierają, 5 osób popiera. */
export function supportLabel(n: number) {
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  return `${n} ${n === 1 ? 'osoba popiera' : few ? 'osoby popierają' : 'osób popiera'}`;
}
