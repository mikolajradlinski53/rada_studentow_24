export type SeatTone = 'empty' | 'present' | 'for' | 'against' | 'abstain';
export type Seat = { key: string; name: string | null; tone: SeatTone };

/**
 * The council chamber: `n` places in half-circle rows, left to right.
 * One unit is the distance between two rows; the middle of the half-circle is (0, 0).
 */
export function hallPlaces(n: number) {
  const inner = [0, 2, 2, 3, 3, 4, 4, 5, 5]; // radius of the first row, by number of rows
  const radii = (rows: number) => Array.from({ length: rows }, (_, i) => inner[rows] + i);
  let rows = 1;
  while (rows < 8 && radii(rows).reduce((s, r) => s + Math.floor(Math.PI * r) + 1, 0) < n) rows++;
  const rs = radii(rows);
  const sum = rs.reduce((a, b) => a + b, 0);
  const counts = rs.map((r) => Math.floor((n * r) / sum));
  // What rounding down left over goes to the longest rows.
  for (let i = rows - 1, left = n - counts.reduce((a, b) => a + b, 0); left > 0; left--, i = i ? i - 1 : rows - 1) counts[i]++;
  return {
    outer: rs[rows - 1],
    places: rs.flatMap((r, i) => Array.from({ length: counts[i] }, (_, k) => {
      const a = counts[i] === 1 ? Math.PI / 2 : Math.PI - (Math.PI * k) / (counts[i] - 1);
      return { a, r, x: Math.cos(a) * r, y: -Math.sin(a) * r };
    })).sort((p, q) => q.a - p.a || q.r - p.r),
  };
}

/**
 * Who sits where. Everyone keeps the same seat while the list stays the same;
 * seats nobody holds stay empty. With more people than seats (a trial for five)
 * only those who are lit get one.
 */
export function seatPeople(people: { id: string; name: string }[], lit: Map<string, { tone: SeatTone; name: string }>, total: number): Seat[] {
  const size = Math.max(total, lit.size, 1);
  const known = new Set(people.map((p) => p.id));
  let all = [...people, ...[...lit].filter(([id]) => !known.has(id)).map(([id, l]) => ({ id, name: l.name }))]
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  if (all.length > size) all = all.filter((p) => lit.has(p.id));
  return Array.from({ length: size }, (_, i) => {
    const p = all[i];
    return p ? { key: p.id, name: p.name, tone: lit.get(p.id)?.tone ?? 'empty' } : { key: `free-${i}`, name: null, tone: 'empty' as const };
  });
}

export const initials = (name: string) => name.length <= 2 ? name : name.trim().split(/\s+/).map((w) => w[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase();
