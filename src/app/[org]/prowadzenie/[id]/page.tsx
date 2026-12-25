import { notFound } from 'next/navigation';
import { getOrgContext } from '@/lib/org';
import { ChairView } from './chair-view';

// The chair's screen: like the projector it lives outside the (dashboard) group,
// so a tablet on the table shows only the sitting.
export default async function ChairPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const { org, id } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();

  return <ChairView org={org} sessionId={id} />;
}
