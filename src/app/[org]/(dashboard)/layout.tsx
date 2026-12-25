import { redirect, notFound } from 'next/navigation';
import { getOrgContext, getMyOrgs, getAuthUser } from '@/lib/org';
import { createServerSupabase } from '@/lib/supabase/server';
import { AppShell } from '@/components/ui/sidebar';

export default async function DashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ org: string }>;
}) {
  const { org: slug } = await params;

  const user = await getAuthUser();
  if (!user) redirect('/login');
  // Signed in with an admin-issued temporary password → choose your own first.
  if (user.user_metadata?.must_change_password) redirect('/ustaw-haslo');

  // Independent lookups in parallel; getOrgContext is cached, so the page reuses it.
  const supabase = await createServerSupabase();
  const [ctx, { data: profile }, orgs] = await Promise.all([
    getOrgContext(slug),
    supabase.from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    getMyOrgs(),
  ]);
  if (!ctx) notFound(); // org missing OR no active mandate here → isolation gate

  // Komisja Rewizyjna: agenda items waiting for its approval (migration 048).
  let reviewCount = 0;
  if (ctx.role === 'auditor') {
    const { count } = await supabase.from('agenda_items')
      .select('id, sessions!inner(term_id, status)', { count: 'exact', head: true })
      .eq('approval_status', 'pending').eq('sessions.term_id', ctx.termId)
      .in('sessions.status', ['draft', 'scheduled', 'in_progress']);
    reviewCount = count ?? 0;
  }

  // Open tasks this person is responsible for (migration 055).
  const { count: taskCount } = ctx.mandateId
    ? await supabase.from('tasks').select('id', { count: 'exact', head: true })
      .eq('assignee_mandate_id', ctx.mandateId).neq('status', 'done')
    : { count: 0 };

  // Petitions waiting for the chair or an admin, where the council takes them (migration 061).
  let petitions: { petitions?: number } = {};
  if (ctx.org.portal_sections.includes('petitions') && (ctx.role === 'admin' || ctx.role === 'chair')) {
    const { count } = await supabase.from('petitions').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'new');
    petitions = { petitions: count ?? 0 };
  }

  // Drafts sent to the presidium (migration 066).
  const { count: proposals } = ctx.role === 'admin' || ctx.role === 'chair'
    ? await supabase.from('proposals').select('id', { count: 'exact', head: true }).eq('term_id', ctx.termId).eq('status', 'submitted')
    : { count: 0 };

  return (
    <AppShell
      accent={ctx.org.accent_color}
      orgSlug={ctx.org.slug}
      orgName={ctx.org.name}
      organId={ctx.organId}
      logoUrl={ctx.org.logo_url}
      userName={profile?.full_name ?? user.email ?? ''}
      role={ctx.role}
      modules={ctx.org.enabled_modules}
      orgs={orgs}
      badges={{ review: reviewCount, tasks: taskCount ?? 0, proposals: proposals ?? 0, ...petitions }}
    >
      {children}
    </AppShell>
  );
}
