/** How many councillors make a quorum (the same rule as in the database). */
export function requiredSeats(seats: number, organ?: { quorum_type?: string | null; quorum_value?: number | null } | null, trial = false) {
  if (!trial && organ?.quorum_type === 'two_thirds') return Math.ceil((seats * 2) / 3);
  if (!trial && organ?.quorum_type === 'custom' && organ.quorum_value) return Number(organ.quorum_value);
  return Math.floor(seats / 2) + 1;
}
