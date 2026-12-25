import { qrCode } from '@/lib/qr';

/** Black on white with the quiet zone a scanner needs, whatever the theme. */
export function Qr({ text, label, className }: { text: string; label: string; className?: string }) {
  const m = qrCode(text);
  const d = m.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg role="img" aria-label={label} viewBox={`-4 -4 ${m.length + 8} ${m.length + 8}`} shapeRendering="crispEdges" className={className}>
      <rect x={-4} y={-4} width="100%" height="100%" fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
