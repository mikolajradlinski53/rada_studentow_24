'use client';

import { useState } from 'react';
import { clsx } from 'clsx';
import { Check, Copy, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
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

/** Second step of signing in; the backup code is for a lost phone (migration 058). */
export function MfaVerify({ factorId, hasBackup }: { factorId: string; hasBackup: boolean }) {
  const [backup, setBackup] = useState(false);
  if (backup) return <BackupSignIn onBack={() => setBackup(false)} />;
  return (
    <>
      <CodeField factorId={factorId} onDone={toApp} autoFocus />
      {hasBackup && (
        <button type="button" onClick={() => setBackup(true)} className={clsx(secondary, 'mt-5')}>
          <KeyRound className="h-4 w-4" /> Użyj kodu zapasowego
        </button>
      )}
    </>
  );
}

function BackupSignIn({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const supabase = createClient();
    const { data, error } = await supabase.rpc('use_mfa_backup_code', { p_code: code });
    if (error || data === 'invalid' || data === 'locked') {
      setBusy(false);
      setError(error ? 'Nie udało się sprawdzić kodu. Odśwież stronę i spróbuj ponownie.'
        : data === 'locked' ? 'Za dużo prób. Spróbuj ponownie za 15 minut.' : 'Kod zapasowy jest nieprawidłowy.');
      return;
    }
    // Whoever has the lost phone is signed out.
    await supabase.auth.signOut({ scope: 'others' });
    if (data === 'enroll') window.location.reload();
    else setDone(true);
  };

  if (done) {
    return (
      <div className="space-y-4 text-center">
        <p role="status" className="text-[15px] leading-relaxed text-zinc-300">
          Kod przyjęty. Logowanie dwuetapowe jest teraz wyłączone. Włącz je w profilu na nowym telefonie.
        </p>
        <button type="button" onClick={toApp} className={primary}>Przejdź do aplikacji</button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <label htmlFor="mfa-backup" className="block px-1 text-[13px] font-medium text-zinc-400">Kod zapasowy</label>
      <input id="mfa-backup" value={code} onChange={(e) => setCode(e.target.value)} autoFocus disabled={busy} maxLength={40}
        autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX"
        className="h-12 w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-3 text-center font-mono text-[16px] uppercase text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30" />
      <p className="px-1 text-[13px] leading-relaxed text-zinc-500">Kod działa raz. Odłączy stary telefon i wyloguje pozostałe urządzenia.</p>
      {error && <p role="alert" className="px-1 text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={busy || !code.trim()} className={primary}>{busy ? 'Sprawdzanie…' : 'Zaloguj się kodem zapasowym'}</button>
      <button type="button" onClick={onBack} disabled={busy} className={secondary}>Wróć do kodu z aplikacji</button>
    </form>
  );
}

/** Shows a fresh backup code, once. */
function BackupCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <h3 className="text-[15px] font-medium text-zinc-100">Zapisz kod zapasowy</h3>
      <p className="text-[13px] leading-relaxed text-zinc-500">
        Zalogujesz się nim, gdy zgubisz telefon. Pokazujemy go tylko raz. Zapisz go na kartce lub w menedżerze haseł, nie na tym telefonie.
      </p>
      <p aria-label="Kod zapasowy" role="group" className="rounded-xl bg-zinc-800/80 px-2 py-4 text-center font-mono text-[17px] font-semibold text-zinc-50 ring-1 ring-zinc-700">{code}</p>
      <button type="button" className={secondary}
        onClick={() => navigator.clipboard.writeText(code).then(() => setCopied(true)).catch(() => setCopied(false))}>
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Skopiowano kod' : 'Skopiuj kod'}
      </button>
      <button type="button" onClick={onDone} className={primary}>Kod zapisany, dalej</button>
    </div>
  );
}

const newBackupCode = async () => (await createClient().rpc('create_mfa_backup_code')).data as string | null;

/** Connects an authenticator app: QR for a second device, link and key for this phone. */
export function MfaEnroll({ onDone = toApp }: { onDone?: () => void }) {
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string; uri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [backup, setBackup] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 2FA is on already; without a code the profile offers one later.
  const connected = async () => {
    const code = await newBackupCode();
    if (code) setBackup(code);
    else onDone();
  };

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

  if (backup) return <BackupCode code={backup} onDone={onDone} />;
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
        <CodeField factorId={factor.id} onDone={() => void connected()} />
      </div>
    </div>
  );
}

/** Profile section: turn 2FA on; people whose role doesn't need it may turn it off. */
export function MfaSettings({ factorId, required, hasBackup }: { factorId: string | null; required: boolean; hasBackup: boolean }) {
  const [backup, setBackup] = useState<string | null>(null);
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

  const createBackup = async () => {
    if (hasBackup && !confirm('Utworzyć nowy kod zapasowy? Poprzedni przestanie działać.')) return;
    setBusy(true); setError(null);
    const code = await newBackupCode();
    setBusy(false);
    if (code) setBackup(code);
    else setError('Nie udało się utworzyć kodu. Zaloguj się ponownie i spróbuj jeszcze raz.');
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
          {backup ? <div className="mt-4"><BackupCode code={backup} onDone={reload} /></div> : (
            <>
              {!hasBackup && <p className="mt-3 text-[13px] leading-relaxed text-amber-300">Nie masz kodu zapasowego. Bez niego zgubiony telefon odetnie Cię od konta.</p>}
              <button type="button" onClick={createBackup} disabled={busy} className={clsx(secondary, 'mt-3 disabled:opacity-50')}>
                <KeyRound className="h-4 w-4" /> {hasBackup ? 'Utwórz nowy kod zapasowy' : 'Utwórz kod zapasowy'}
              </button>
            </>
          )}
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
