import { notFound } from 'next/navigation';
import { getOrgContext } from '@/lib/org';
import { isVotingRole } from '@/lib/roles';
import { FirstSteps } from './first-steps';

export const metadata = { title: 'Pierwsze kroki · RadaStudentów24' };

export default async function StartPage({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const ctx = await getOrgContext(org);
  if (!ctx) notFound();
  return <FirstSteps org={org} voter={isVotingRole(ctx.role)} />;
}
