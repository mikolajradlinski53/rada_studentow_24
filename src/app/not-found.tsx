import Link from 'next/link';

export const metadata = { title: 'Nie ma takiej strony' };

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <h1 className="text-[22px] font-semibold tracking-tight text-zinc-50">Nie ma takiej strony</h1>
      <p className="mt-2 max-w-sm text-[15px] leading-relaxed text-zinc-400">Link jest nieaktualny albo nie masz do niej dostępu.</p>
      <Link href="/" className="press mt-6 flex h-11 items-center rounded-xl bg-indigo-600 px-5 text-[15px] font-semibold text-white hover:bg-indigo-500">
        Strona główna
      </Link>
    </main>
  );
}
