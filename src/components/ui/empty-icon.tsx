import { hallPlaces } from '@/lib/hall';

const { places, outer } = hallPlaces(24);

/** Head of an empty list: the icon in front of a quiet, empty chamber. */
export function EmptyIcon({ icon: Icon }: { icon: (p: { className?: string }) => React.ReactNode }) {
  return (
    <div className="relative mx-auto h-20 w-36" aria-hidden>
      <svg viewBox={`${-outer - 0.5} ${-outer - 0.5} ${2 * outer + 1} ${outer + 1}`} className="absolute inset-x-0 top-0 w-full">
        {places.map((p, i) => <circle key={i} cx={p.x.toFixed(3)} cy={p.y.toFixed(3)} r={0.36} className="fill-zinc-800/70" />)}
      </svg>
      <span className="absolute bottom-0 left-1/2 flex h-12 w-12 -translate-x-1/2 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900 text-indigo-300 shadow-lg">
        <Icon className="h-6 w-6" />
      </span>
    </div>
  );
}
