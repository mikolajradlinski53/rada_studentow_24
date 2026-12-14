'use client';

import { useCallback, useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Copy, Link2, Mail, Share2, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { addScrutineer, issueScrutineerLink, removeScrutineer } from '@/app/[org]/(dashboard)/sessions/[id]/scrutiny-actions';
import type { SessionScrutineer } from '@/types/database';

export type CommitteeCandidate = { name: string; email: string };

/**
 * Komisja Skrutacyjna of one sitting (migration 044): appointed anew at every
 * sitting, from the council or from outside. Members sign in with their own
 * account; a guest gets a one-time sign-in link valid for this sitting only.
 */
export function ScrutinyCommittee({ org, sessionId, members, canManage }: {
  org: string;
  sessionId: string;
  /** Accounts of the term (they log in normally; suggested in the email field). */
  members: CommitteeCandidate[];
  canManage: boolean;
}) {
  const [rows, setRows] = useState<SessionScrutineer[] | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ id: string; email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const { data } = await createClient().from('session_scrutineers')
      .select('*').eq('session_id', sessionId).order('created_at');
    setRows((data as SessionScrutineer[]) ?? []);
  }, [sessionId]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const memberEmails = new Set(members.map((m) => m.email.toLowerCase()));

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('add'); setError(null);
    const known = members.find((m) => m.email.toLowerCase() === email.trim().toLowerCase());
    const res = await addScrutineer(org, sessionId, email, name || known?.name || '');
    setBusy(null);
    if (res.error) { setError(res.error); return; }
    setEmail(''); setName('');
    void load();
  };

  const remove = async (r: SessionScrutineer) => {
    if (!confirm(`Usunąć ${r.full_name || r.email} z komisji?`)) return;
    setBusy(r.id); setError(null);
    const res = await removeScrutineer(org, sessionId, r.id);
    setBusy(null);
    if (res.error) { setError(res.error); return; }
    if (link?.id === r.id) setLink(null);
    void load();
  };

  const issue = async (r: SessionScrutineer) => {
    setBusy(r.id); setError(null); setCopied(false);
    const res = await issueScrutineerLink(org, sessionId, r.id);
    setBusy(null);
    if (res.error || !res.url) { setError(res.error ?? 'Nie udało się utworzyć linku.'); return; }
    setLink({ id: r.id, email: r.email, url: res.url });
    void load();
  };

  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { /* the field stays selectable */ }
  };
  const share = () => {
    if (link && navigator.share) void navigator.share({ title: 'Wejście dla Komisji Skrutacyjnej', url: link.url }).catch(() => {});
  };
  const mailto = link
    ? `mailto:${link.email}?subject=${encodeURIComponent('Komisja Skrutacyjna: link wejścia')}&body=${encodeURIComponent(
      `Link do panelu Komisji Skrutacyjnej (jednorazowy, ważny ok. godziny):\n\n${link.url}\n\nOtwórz go na telefonie, którego użyjesz na posiedzeniu.`)}`
    : '#';

  if (!rows) return null;
  if (!canManage && rows.length === 0) return null;

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
      <div className="flex items-center gap-2 text-[14px] font-medium text-zinc-200">
        <ShieldCheck className="h-4 w-4 text-amber-300" /> Komisja Skrutacyjna
      </div>
      <p className="mt-1 text-[13px] leading-relaxed text-zinc-500">
        Sprawdza i ogłasza wyniki głosowań tego posiedzenia.
        {canManage && rows.length === 0 && ' Bez komisji wyniki ogłasza Komisja Rewizyjna, a gdy jej nie ma, pojawiają się od razu.'}
      </p>

      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-zinc-800/80 overflow-hidden rounded-xl border border-zinc-800">
          {rows.map((r) => {
            const member = memberEmails.has(r.email);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] text-zinc-100">{r.full_name || r.email}</div>
                  <div className="truncate text-[12px] text-zinc-500">
                    {r.full_name ? `${r.email} · ` : ''}{member ? 'loguje się swoim kontem' : 'gość, wejście linkiem'}
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 gap-1.5">
                    {!member && (
                      <button onClick={() => issue(r)} disabled={busy === r.id}
                        className="press inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-700/70 px-3 text-[13px] font-medium text-amber-200 hover:bg-amber-900/20 disabled:opacity-50">
                        <Link2 className="h-3.5 w-3.5" /> {busy === r.id ? 'Tworzenie…' : 'Link wejścia'}
                      </button>
                    )}
                    <button onClick={() => remove(r)} disabled={busy === r.id} aria-label={`Usuń ${r.full_name || r.email}`}
                      className="press flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-800 hover:text-red-400 disabled:opacity-50">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {link && (
        <div className="mt-3 rounded-xl border border-amber-800/60 bg-amber-950/20 p-3.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[13px] leading-snug text-amber-100">
              Jednorazowy link dla <span className="font-medium">{link.email}</span>. Działa raz, przez ok. godzinę, i daje dostęp
              tylko do panelu komisji tego posiedzenia.
            </p>
            <button onClick={() => setLink(null)} aria-label="Zamknij"
              className="press -mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-200">
              <X className="h-4 w-4" />
            </button>
          </div>
          <input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} aria-label="Link wejścia"
            className="mt-2.5 h-10 w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3 font-mono text-[12px] text-zinc-300" />
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button onClick={copy}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 text-[13px] font-semibold text-white hover:bg-amber-500">
              <Copy className="h-4 w-4" /> {copied ? 'Skopiowano' : 'Kopiuj'}
            </button>
            <a href={mailto}
              className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
              <Mail className="h-4 w-4" /> Wyślij mailem
            </a>
            {typeof navigator !== 'undefined' && 'share' in navigator && (
              <button onClick={share}
                className="press inline-flex h-10 items-center gap-1.5 rounded-xl border border-zinc-700 px-3.5 text-[13px] font-medium text-zinc-200 hover:border-zinc-500">
                <Share2 className="h-4 w-4" /> Udostępnij
              </button>
            )}
          </div>
        </div>
      )}

      {canManage && (
        <form onSubmit={add} className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
            list={`scrutiny-members-${sessionId}`} placeholder="email" aria-label="Email członka komisji"
            className="h-11 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3.5 text-[15px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500" />
          <datalist id={`scrutiny-members-${sessionId}`}>
            {members.map((m) => <option key={m.email} value={m.email}>{m.name}</option>)}
          </datalist>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="imię i nazwisko (opcjonalnie)" aria-label="Imię i nazwisko"
            className="h-11 rounded-xl border border-zinc-700 bg-zinc-800/80 px-3.5 text-[15px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500" />
          <button type="submit" disabled={busy === 'add' || !email}
            className={clsx('press inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-[14px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40')}>
            <UserPlus className="h-4 w-4" /> {busy === 'add' ? 'Dodawanie…' : 'Dodaj'}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-[13px] text-red-400">{error}</p>}
    </div>
  );
}
