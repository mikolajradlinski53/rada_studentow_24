'use client';

import { useState } from 'react';
import { clsx } from 'clsx';
import { Check, Copy, ExternalLink, ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

const primary = 'press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40';
const secondary = 'press flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 text-[14px] font-medium text-zinc-200 hover:border-zinc-500';

/** Six digits from the authenticator app; submits itself on the last one. */
function CodeField({ factorId, onDone, autoFocus }: { factorId: string; onDone: () => void; autoFocus?: boolean }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verify = async (value: string) => {
    if (value.length !== 6 || busy) return;
    setBusy(true); setError(null);
    const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId, code: value });
    if (error) {
      setBusy(false); setCode('');
      setError(error.status === 429
        ? 'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.'
        : 'Kod jest nieprawidłowy. Wpisz aktualny kod i sprawdź, czy telefon ma automatycznie ustawioną godzinę.');
      return;
    }
    onDone();
  };

  return (
    <div>
      <label htmlFor="mfa-code" className="sr-only">Kod z aplikacji uwierzytelniającej</label>
      <input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus={autoFocus}
        value={code} disabled={busy} placeholder="••••••"
        onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); void verify(v); }}
        className="h-14 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-center font-mono text-2xl tabular-nums tracking-[0.5em] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
      {busy && <p role="status" className="mt-2 text-center text-[13px] text-zinc-500">Sprawdzanie…</p>}
      {error && <p role="alert" className="mt-2 text-center text-sm leading-snug text-red-400">{error}</p>}
    </div>
  );
}

const toApp = () => window.location.replace('/');

/** Second step of signing in. */
export function MfaVerify({ factorId }: { factorId: string }) {
  return <CodeField factorId={factorId} onDone={toApp} autoFocus />;
}

/** Connects an authenticator app: QR for a second device, link and key for this phone. */
export function MfaEnroll({ onDone = toApp }: { onDone?: () => void }) {
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string; uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true); setError(null);
    const { mfa } = createClient().auth;
    // An attempt abandoned halfway leaves an unverified factor behind.
    const { data: existing } = await mfa.listFactors();
    for (const f of existing?.all ?? []) if (f.status === 'unverified') await mfa.unenroll({ factorId: f.id });
    const { data, error } = await mfa.enroll({ factorType: 'totp', friendlyName: 'Aplikacja uwierzytelniająca', issuer: 'RadaStudentów24' });
    setBusy(false);
    if (error) {
      console.error('MFA enroll failed:', error);
      setError('Nie udało się rozpocząć. Odśwież stronę i spróbuj ponownie.');
      return;
    }
    setFactor({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri });
  };

  if (!factor) {
    return (
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-zinc-500">
          Potrzebujesz aplikacji, która pokazuje kody, np. Hasła na iPhonie, Google Authenticator lub Microsoft Authenticator.
        </p>
        <button type="button" onClick={start} disabled={busy} className={primary}>{busy ? 'Przygotowuję…' : 'Włącz logowanie dwuetapowe'}</button>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <h3 className="text-[15px] font-medium text-zinc-100">1. Dodaj konto w aplikacji z kodami</h3>
        <p className="text-[13px] leading-relaxed text-zinc-500">Na tym telefonie otwórz link albo skopiuj klucz. Z innego urządzenia zeskanuj kod QR.</p>
        <a href={factor.uri} className={secondary}><ExternalLink className="h-4 w-4" /> Otwórz w aplikacji z kodami</a>
        <button type="button" className={secondary}
          onClick={() => navigator.clipboard.writeText(factor.secret).then(() => setCopied(true)).catch(() => setCopied(false))}>
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Skopiowano klucz' : 'Skopiuj klucz'}
        </button>
        <p className="break-all text-center font-mono text-[12px] text-zinc-500">{factor.secret}</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={factor.qr} alt="Kod QR do zeskanowania w aplikacji z kodami" className="mx-auto h-44 w-44 rounded-2xl bg-white p-2" />
      </div>
      <div className="space-y-3">
        <h3 className="text-[15px] font-medium text-zinc-100">2. Wpisz kod, który pokazuje aplikacja</h3>
        <CodeField factorId={factor.id} onDone={onDone} />
      </div>
    </div>
  );
}

/** Profile section: turn 2FA on; people whose role doesn't need it may turn it off. */
export function MfaSettings({ factorId, required }: { factorId: string | null; required: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = () => window.location.reload();

  const disable = async () => {
    if (!factorId || !confirm('Wyłączyć logowanie dwuetapowe? Do zalogowania wystarczy wtedy samo hasło.')) return;
    setBusy(true); setError(null);
    const { auth } = createClient();
    const { error } = await auth.mfa.unenroll({ factorId });
    if (error) { setBusy(false); setError('Nie udało się wyłączyć. Zaloguj się ponownie i spróbuj jeszcze raz.'); return; }
    await auth.refreshSession();
    reload();
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
      <p className={clsx('text-xs leading-relaxed text-zinc-500', !factorId && 'mb-3')}>
        Po haśle podajesz jeszcze kod z telefonu, więc samo hasło nikomu nie wystarczy.
        {required && ' W Twojej roli jest to wymagane.'}
      </p>
      {factorId ? (
        <>
          <p className="mt-3 flex items-center gap-2 text-[15px] text-emerald-400"><ShieldCheck className="h-5 w-5" /> Włączone</p>
          {!required && (
            <button type="button" onClick={disable} disabled={busy} className={clsx(secondary, 'mt-3 disabled:opacity-50')}>
              {busy ? 'Wyłączam…' : 'Wyłącz'}
            </button>
          )}
        </>
      ) : <MfaEnroll onDone={reload} />}
      {error && <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>}
    </div>
  );
}
