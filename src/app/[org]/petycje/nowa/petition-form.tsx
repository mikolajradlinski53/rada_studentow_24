'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { submitPetition, type SubmitState } from '../actions';

const field = 'w-full rounded-xl border border-zinc-700 bg-zinc-800/80 px-4 text-[16px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30';
const label = 'mb-2 block px-1 text-[13px] font-medium text-zinc-400';

export function PetitionForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<SubmitState, FormData>(submitPetition.bind(null, slug), {});
  // Controlled: React clears uncontrolled fields after an action, also a failed one.
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [contact, setContact] = useState('');

  if (state.sent) {
    return (
      <div role="status" className="mt-6 rounded-2xl border border-emerald-800/60 bg-emerald-950/20 p-5">
        <p className="text-[17px] font-semibold text-zinc-100">Petycja wysłana</p>
        <p className="mt-1 text-[15px] leading-relaxed text-zinc-300">Pojawi się na stronie, gdy rada ją zatwierdzi.</p>
        <Link href={`/${slug}/petycje`} className="press mt-4 inline-flex h-11 items-center rounded-xl border border-zinc-700 px-4 text-[15px] font-medium text-zinc-200">Zobacz petycje</Link>
      </div>
    );
  }
  return (
    <form action={action} className="mt-6 space-y-5">
      <div>
        <label htmlFor="p-title" className={label}>Czego dotyczy</label>
        <input id="p-title" name="title" required minLength={5} maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder="np. Dłuższe godziny otwarcia biblioteki" className={`${field} h-12`} />
      </div>
      <div>
        <label htmlFor="p-body" className={label}>Treść</label>
        <textarea id="p-body" name="body" required minLength={20} maxLength={5000} rows={8} value={body} onChange={(e) => setBody(e.target.value)}
          placeholder="Co jest nie tak i co rada może z tym zrobić?" className={`${field} py-3 leading-relaxed`} />
      </div>
      <div>
        <label htmlFor="p-contact" className={label}>Kontakt do Ciebie <span className="font-normal text-zinc-600">(opcjonalnie)</span></label>
        <input id="p-contact" name="contact" maxLength={200} value={contact} onChange={(e) => setContact(e.target.value)} className={`${field} h-12`} />
        <p className="mt-1.5 px-1 text-[12px] leading-relaxed text-zinc-500">Zobaczy go tylko prezydium rady, żeby o coś dopytać. Usuniemy go 30 dni po zamknięciu sprawy.</p>
      </div>
      <div className="hidden" aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
      {state.error && <p role="alert" className="px-1 text-sm text-red-400">{state.error}</p>}
      <button type="submit" disabled={pending}
        className="press h-12 w-full rounded-xl bg-indigo-600 text-[15px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
        {pending ? 'Wysyłanie…' : 'Wyślij do rady'}
      </button>
    </form>
  );
}
