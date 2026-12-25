'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { clsx } from 'clsx';
import { Check, UserCheck, UserX } from 'lucide-react';
import { Hall } from '@/components/session/hall';
import { AdoptedGlow } from '@/components/session/adopted-glow';
import { NotificationNudge } from '@/components/pwa/notification-toggle';
import { finishIntro } from '@/lib/intro';
import type { Seat, SeatTone } from '@/lib/hall';
import type { BallotChoice } from '@/types/database';

const ME = 5;
/** The other ten of a made-up council: in the room, then how they vote. */
const OTHERS: (BallotChoice | null)[] = ['for', 'for', 'against', 'for', 'for', null, 'for', 'abstain', 'for', 'against', 'for'];
const room = (mine: SeatTone, voted: boolean): Seat[] =>
  OTHERS.map((c, i) => ({ key: String(i), name: i === ME ? 'Ty' : null, tone: i === ME ? mine : voted ? c! : 'present' }));

const CHOICES: { value: BallotChoice; label: string; tone: string }[] = [
  { value: 'for', label: 'Za', tone: 'bg-emerald-600 text-white hover:bg-emerald-500' },
  { value: 'against', label: 'Przeciw', tone: 'bg-red-600 text-white hover:bg-red-500' },
  { value: 'abstain', label: 'Wstrzymuję się', tone: 'bg-zinc-700 text-zinc-50 hover:bg-zinc-600' },
];

/** Three screens for a newcomer, the last one a pretend vote. Nothing leaves the phone. */
export function FirstSteps({ org, voter }: { org: string; voter: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [coming, setComing] = useState<boolean | null>(null);
  const [here, setHere] = useState(false);
  const [choice, setChoice] = useState<BallotChoice | null>(null);
  const [votedAt, setVotedAt] = useState('');
  const [leaving, setLeaving] = useState(false);

  const leave = async () => {
    setLeaving(true);
    await finishIntro();
    router.push(`/${org}/sessions`);
    router.refresh();
  };
  const total = (c: BallotChoice) => OTHERS.filter((o) => o === c).length + (choice === c ? 1 : 0);

  return (
    <div className="mx-auto flex max-w-md flex-col">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-1 gap-1.5" role="img" aria-label={`Krok ${step + 1} z 3`}>
          {[0, 1, 2].map((i) => <span key={i} className={clsx('h-1.5 flex-1 rounded-full transition-colors duration-300', i <= step ? 'bg-indigo-500' : 'bg-zinc-800')} />)}
        </div>
        <button onClick={leave} disabled={leaving} className="press h-9 rounded-xl px-2.5 text-[14px] text-zinc-400 hover:text-zinc-200">Pomiń</button>
      </div>

      <div key={step} className="rise mt-8">
        {step === 0 && (
          <>
            <Title text="Powiedz, czy będziesz">Najbliższe posiedzenie czeka na ekranie głównym. Dzięki Twojej odpowiedzi prowadzący wie, czy zbierze się kworum.</Title>
            <div className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
              <div className="text-[15px] font-medium text-zinc-100">Będziesz na posiedzeniu?</div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <Answer on={coming === true} tone="bg-emerald-600 text-white" onClick={() => setComing(true)}><UserCheck className="h-4 w-4" /> Będę</Answer>
                <Answer on={coming === false} tone="bg-zinc-700 text-zinc-50" onClick={() => setComing(false)}><UserX className="h-4 w-4" /> Nie będę</Answer>
              </div>
              <p className="mt-3 min-h-10 text-[13px] leading-relaxed text-zinc-400" aria-live="polite">
                {coming === null ? 'Dotknij, to tylko ćwiczenie.' : coming ? 'Tyle wystarczy. Odpowiedź możesz zmienić aż do rozpoczęcia.' : 'Możesz też dopisać powód. Zobaczy go tylko prowadzący.'}
              </p>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <Title text="Zajmij miejsce na sali">Gdy posiedzenie się zacznie, wejdź na nie w aplikacji. Obecność potwierdzasz przyciskiem albo zaznacza ją prowadzący.</Title>
            <div className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
              <Hall seats={room(here ? 'present' : 'empty', false)} letters label={here ? 'Sala: wszystkie miejsca zajęte' : 'Sala: Twoje miejsce jest wolne'} className="mx-auto max-w-72" />
              {here ? (
                <p className="mt-4 flex h-12 items-center justify-center gap-1.5 text-[15px] font-medium text-emerald-400"><Check className="h-4 w-4" strokeWidth={3} /> Twoje miejsce się świeci</p>
              ) : (
                <button onClick={() => { navigator.vibrate?.(20); setHere(true); }} className="press mt-4 h-12 w-full rounded-xl bg-emerald-600 text-[15px] font-semibold text-white hover:bg-emerald-500">Potwierdź obecność</button>
              )}
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <Title text="Zagłosuj na próbę">{voter ? 'Gdy ruszy głosowanie, te przyciski pojawią się same.' : 'W tej radzie głosują radni. Zobacz, jak to u nich wygląda.'} Tutaj nic się nie zapisuje.</Title>
            <div className="relative mt-6 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4">
              {choice && <AdoptedGlow vote={{ id: 'proba', result: 'passed', results_announced_at: votedAt }} />}
              <p className="text-[17px] font-semibold leading-snug text-zinc-100">Czy rada powinna kupić ekspres do kawy?</p>
              {choice ? (
                <div aria-live="polite">
                  <Hall seats={room(choice, true)} letters label="Głosy na sali" className="mx-auto mt-4 max-w-72" />
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <span className="pop rounded-full bg-emerald-900/50 px-3 py-1 text-[14px] font-semibold text-emerald-300">Przyjęto</span>
                    <span className="text-[14px] tabular-nums text-zinc-300">{total('for')} za, {total('against')} przeciw, {total('abstain')} wstrz.</span>
                  </div>
                  <p className="mt-3 text-[13px] leading-relaxed text-zinc-400">W głosowaniu jawnym widać, kto jak głosował. W tajnym są tylko liczby.</p>
                </div>
              ) : (
                <div className="mt-4 space-y-2.5">
                  {CHOICES.map((c) => (
                    <button key={c.value} onClick={() => { navigator.vibrate?.(30); setVotedAt(new Date().toISOString()); setChoice(c.value); }}
                      className={clsx('press h-14 w-full rounded-xl text-[16px] font-semibold', c.tone)}>{c.label}</button>
                  ))}
                </div>
              )}
            </div>
            {choice && <div className="mt-4 empty:hidden"><NotificationNudge /></div>}
          </>
        )}
      </div>

      <div className="mt-6 flex gap-2.5">
        {step > 0 && <button onClick={() => setStep(step - 1)} className="press h-12 rounded-xl border border-zinc-700 px-5 text-[15px] text-zinc-300 hover:border-zinc-500">Wstecz</button>}
        <button onClick={step < 2 ? () => setStep(step + 1) : leave} disabled={leaving}
          className="press h-12 flex-1 rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
          {step < 2 ? 'Dalej' : 'Przejdź do aplikacji'}
        </button>
      </div>
    </div>
  );
}

function Title({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <>
      <h1 className="text-[24px] font-semibold leading-tight tracking-tight text-zinc-50">{text}</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-zinc-400">{children}</p>
    </>
  );
}

function Answer({ on, tone, onClick, children }: { on: boolean; tone: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={on}
      className={clsx('press flex h-12 items-center justify-center gap-2 rounded-xl text-[15px] font-semibold', on ? tone : 'border border-zinc-700 text-zinc-200 hover:border-zinc-500')}>
      {children}
    </button>
  );
}
