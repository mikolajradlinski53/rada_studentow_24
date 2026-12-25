import { CloudOff } from 'lucide-react';

/** In place of the ballot, while it can't be sent. */
export function BallotWaiting() {
  return (
    <div role="status" className="mt-5 rounded-xl border border-amber-700/60 bg-amber-950/20 px-4 py-4 text-center">
      <p className="flex items-center justify-center gap-2 text-[16px] font-semibold text-amber-200">
        <CloudOff className="h-4 w-4 animate-pulse" /> Głos czeka na sieć
      </p>
      <p className="mt-1 text-[14px] leading-snug text-zinc-300">Wyśle się sam, gdy wróci połączenie. Nie zamykaj aplikacji.</p>
    </div>
  );
}
