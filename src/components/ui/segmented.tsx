import { clsx } from 'clsx';

export function Segmented<T extends string>({
  label, options, value, onChange, hint,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  hint?: string;
}) {
  return (
    <div className="space-y-2">
      <div className="px-1 text-[13px] font-medium text-zinc-400">{label}</div>
      <div role="radiogroup" aria-label={label}
        className="grid rounded-xl bg-zinc-900 p-1 ring-1 ring-zinc-800" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
            className={clsx('h-10 rounded-lg text-[14px] font-medium transition-colors',
              value === o.value ? 'bg-zinc-700/80 text-zinc-50 shadow-sm' : 'text-zinc-400 hover:text-zinc-200')}>
            {o.label}
          </button>
        ))}
      </div>
      {hint && <p className="px-1 text-[13px] text-zinc-500">{hint}</p>}
    </div>
  );
}
