-- Access rules checked on the real database inside a transaction that is rolled
-- back (docs/db-access-rules.md). Run: npm run db:test
begin;
create temp table probe_out(n int, step text, expected text, got text, ok bool) on commit drop;
create temp table cases(n int, step text, expected text, uid uuid, q text, aal text default 'aal1') on commit drop;
grant all on probe_out, cases to authenticated;
-- The final state, also while the obligation is not switched on yet (migration 052).
create or replace function mfa_enforced() returns boolean language sql immutable set search_path = public as 'select true';

do $$
declare
  v_term uuid; v_organ uuid; v_org uuid; v_old uuid; p uuid[]; m uuid[]; oldm uuid;
  s uuid[] := '{}'; v uuid[] := '{}'; x uuid; y uuid; cand uuid; pend uuid; appr uuid; f1 uuid; f2 uuid; sa uuid; trial uuid; tk uuid; oldt uuid; st uuid; slg text; pt uuid; pc uuid; stq uuid; vq uuid; sc uuid; ex uuid; pl uuid; str uuid; i int;
begin
  select t.id, t.organ_id, o.org_id into v_term, v_organ, v_org
  from terms t join organs o on o.id = t.organ_id where t.is_active limit 1;
  -- Superadmins may do everything, so they prove nothing.
  select array_agg(profile_id), array_agg(id) into p, m from (
    select mm.profile_id, mm.id from mandates mm
    where mm.term_id = v_term and mm.is_active and mm.role = 'member'
      and not exists (select 1 from platform_admins a where a.profile_id = mm.profile_id)
    and not exists (select 1 from auth.mfa_factors f where f.user_id = mm.profile_id)
    order by mm.id limit 9) q;
  if coalesce(array_length(p, 1), 0) < 9 then raise exception 'test needs 9 active members without 2FA'; end if;

  -- Sittings: 1 open vote, 2 secret vote, 3 election, 4 circular. Person 6 chairs the first.
  for i in 1..4 loop
    insert into sessions (organ_id, term_id, title, scheduled_at, status, kind, attendance_mode, chaired_by)
    values (v_organ, v_term, 'probe', now(), 'in_progress', case when i = 4 then 'circular' else 'sitting' end, 'chair',
            case when i = 1 then p[6] end) returning id into x;
    insert into votes (session_id, title, status, vote_type, vote_kind)
    values (x, 'probe', 'open', case when i in (2, 3) then 'secret' else 'open' end,
            case when i = 3 then 'election' else 'motion' end) returning id into y;
    s := s || x; v := v || y;
  end loop;
  insert into vote_candidates (vote_id, name) values (v[3], 'probe') returning id into cand;

  -- 1 present, 2 not on the list, 3 left early, 4 present but mandate revoked, 5 late
  for i in 1..3 loop
    insert into attendance (session_id, mandate_id, status)
    values (s[i], m[1], 'present'), (s[i], m[3], 'left_early'), (s[i], m[4], 'present'), (s[i], m[5], 'late');
  end loop;
  update mandates set is_active = false where id = m[4];
  insert into terms (organ_id, label, starts_at, ends_at, is_active)
  values (v_organ, 'probe-old', '2000-01-01', '2001-01-01', false) returning id into v_old;
  insert into mandates (term_id, profile_id, role, is_active) values (v_old, p[1], 'member', true) returning id into oldm;

  insert into floor_requests (session_id, mandate_id, kind) values (s[1], m[1], 'speak') returning id into f1;
  insert into floor_requests (session_id, mandate_id, kind) values (s[1], m[2], 'speak') returning id into f2;

  insert into agenda_items (session_id, position, title) values (s[1], 1, 'probe pending') returning id into pend;
  insert into agenda_items (session_id, position, title) values (s[1], 2, 'probe approved') returning id into appr;
  update agenda_items set approval_status = 'pending' where id = pend;
  update agenda_items set approval_status = 'approved' where id = appr;
  insert into agenda_attachments (agenda_item_id, file_name, file_url)
  select a, 'probe.pdf', format('%s/%s/%s/probe.pdf', v_org, s[1], a) from unnest(array[pend, appr]) a;
  insert into agenda_comments (agenda_item_id, mandate_id, body) values (pend, m[5], 'probe'), (appr, m[5], 'probe');
  insert into storage.objects (bucket_id, name)
  select 'materials', format('%s/%s/%s/probe.pdf', v_org, s[1], a) from unnest(array[pend, appr]) a;

  -- Person 7 joins the Komisja Rewizyjna; person 8 turned 2FA on; one superadmin.
  update mandates set role = 'auditor' where id = m[7];
  insert into attendance (session_id, mandate_id, status) values (s[1], m[8], 'present');
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), p[8], 'probe', 'totp', 'verified', now(), now(), 'probe');
  select a.profile_id into sa from platform_admins a order by 1 limit 1;

  insert into cases (n, step, expected, uid, q) values
  (1,  'open vote: present', 'ok', p[1], format('select cast_ballot(%L,%L,''for'')', v[1], m[1])),
  (2,  'open vote: not on the list', 'not_checked_in', p[2], format('select cast_ballot(%L,%L,''for'')', v[1], m[2])),
  (3,  'open vote: left early', 'not_checked_in', p[3], format('select cast_ballot(%L,%L,''for'')', v[1], m[3])),
  (4,  'open vote: inactive mandate', 'not_authorized', p[4], format('select cast_ballot(%L,%L,''for'')', v[1], m[4])),
  (5,  'open vote: mandate of another term', 'not_authorized', p[1], format('select cast_ballot(%L,%L,''for'')', v[1], oldm)),
  (6,  'open vote: late', 'ok', p[5], format('select cast_ballot(%L,%L,''for'')', v[1], m[5])),
  (7,  'secret vote: present', 'ok', p[1], format('select cast_ballot(%L,%L,''for'')', v[2], m[1])),
  (8,  'secret vote: not on the list', 'not_checked_in', p[2], format('select cast_ballot(%L,%L,''for'')', v[2], m[2])),
  (9,  'election: present', 'ok', p[1], format('select cast_election_ballots(%L,%L,array[%L]::uuid[])', v[3], m[1], cand)),
  (10, 'election: not on the list', 'not_checked_in', p[2], format('select cast_election_ballots(%L,%L,array[%L]::uuid[])', v[3], m[2], cand)),
  (11, 'circular: no attendance needed', 'ok', p[2], format('select cast_ballot(%L,%L,''for'')', v[4], m[2])),
  (12, 'profile: change email', 'permission denied', p[2], format('update profiles set email=''probe@example.invalid'' where id=%L', p[2])),
  (13, 'profile: change name', 'ok', p[2], format('update profiles set full_name=''Probe'' where id=%L', p[2])),
  (20, 'floor: call oneself', 'floor_chair_only', p[1], format('update floor_requests set status=''speaking'', called_at=now() where id=%L', f1)),
  (21, 'floor: add own time', 'floor_chair_only', p[1], format('update floor_requests set extra_seconds=600 where id=%L', f1)),
  (22, 'floor: request starting as speaking', 'floor_chair_only', p[5], format('insert into floor_requests(session_id,mandate_id,kind,status) values(%L,%L,''speak'',''speaking'')', s[1], m[5])),
  (23, 'floor: ordinary request', 'ok', p[5], format('insert into floor_requests(session_id,mandate_id,kind) values(%L,%L,''speak'')', s[1], m[5])),
  (24, 'floor: withdraw own', 'ok', p[1], format('update floor_requests set status=''withdrawn'' where id=%L', f1)),
  (25, 'floor: chair calls a speaker', 'ok', p[6], format('update floor_requests set status=''speaking'', called_at=now() where id=%L', f2)),
  (30, 'pending item: councillor, materials', 'rows=0', p[1], format('select 1 from agenda_attachments where agenda_item_id=%L', pend)),
  (31, 'pending item: councillor, comments', 'rows=0', p[1], format('select 1 from agenda_comments where agenda_item_id=%L', pend)),
  (32, 'pending item: councillor, file', 'rows=0', p[1], format('select 1 from storage.objects where bucket_id=''materials'' and name like ''%%/%s/%%''', pend)),
  (33, 'pending item: councillor adds a comment', 'row-level security', p[1], format('insert into agenda_comments(agenda_item_id,mandate_id,body) values(%L,%L,''x'')', pend, m[1])),
  (34, 'pending item: chair, materials', 'ok', p[6], format('select 1 from agenda_attachments where agenda_item_id=%L', pend)),
  (35, 'pending item: chair, file', 'ok', p[6], format('select 1 from storage.objects where bucket_id=''materials'' and name like ''%%/%s/%%''', pend)),
  (36, 'approved item: councillor, materials', 'ok', p[1], format('select 1 from agenda_attachments where agenda_item_id=%L', appr)),
  (37, 'approved item: councillor, file', 'ok', p[1], format('select 1 from storage.objects where bucket_id=''materials'' and name like ''%%/%s/%%''', appr)),
  (38, 'approved item: councillor adds a comment', 'ok', p[1], format('insert into agenda_comments(agenda_item_id,mandate_id,body) values(%L,%L,''x'')', appr, m[1])),
  (39, 'approved item: inactive mandate, materials', 'rows=0', p[4], format('select 1 from agenda_attachments where agenda_item_id=%L', appr)),
  -- Written (or not) is checked below: members cannot read the log.
  (40, 'audit: councillor forges vote.closed', 'ok', p[1], format('select log_audit(''vote.closed'',''vote'',%L)', v[1])),
  (41, 'audit: ballot.cast without voting', 'ok', p[3], format('select log_audit(''ballot.cast'',''vote'',%L)', v[1])),
  (42, 'audit: ballot.cast after voting', 'ok', p[1], format('select log_audit(''ballot.cast'',''vote'',%L,''{"choice":"for"}'')', v[1])),
  (43, 'audit: ballot.cast repeated', 'ok', p[1], format('select log_audit(''ballot.cast'',''vote'',%L)', v[1])),
  (44, 'audit: chair closes the vote', 'ok', p[6], format('select log_audit(''vote.closed'',''vote'',%L)', v[1])),
  (45, 'audit: unknown action', 'ok', p[6], format('select log_audit(''made.up'',''vote'',%L)', v[1]));

  -- A finished rehearsal chaired by person 6, for 5 people; 1 said yes, 2 said no.
  insert into sessions (organ_id, term_id, title, scheduled_at, status, chaired_by, trial_seats)
  values (v_organ, v_term, 'rehearsal', now(), 'in_progress', p[6], 5) returning id into trial;
  insert into agenda_items (session_id, position, title) values (trial, 1, 'probe');
  insert into votes (session_id, title, status, result, results_announced_at) values (trial, 'probe', 'closed', 'passed', now());
  insert into session_rsvps (session_id, mandate_id, status) values (trial, m[1], 'yes'), (trial, m[2], 'no');
  insert into push_subscriptions (profile_id, endpoint, p256dh, auth) values (p[1], 'probe-yes', 'x', 'x'), (p[2], 'probe-no', 'x', 'x');
  insert into mandates (term_id, profile_id, role, is_active) values (v_old, p[2], 'chair', true);

  insert into cases (n, step, expected, uid, q) values
  (80, 'trial: name says so', 'ok', p[1], format('select 1 from sessions where id=%L and title=''Próba: rehearsal''', trial)),
  (81, 'trial: quorum of 5 people is 3', 'ok', p[1], format('select 1 where (calculate_quorum(%L)->>''required'')::int=3', trial)),
  (82, 'trial: chair turns a real sitting into one', 'trial_is_fixed', p[6], format('update sessions set trial_seats=2 where id=%L', s[1])),
  (83, 'trial: chair makes it real', 'trial_is_fixed', p[6], format('update sessions set trial_seats=null where id=%L', trial)),
  (84, 'trial: no resolution by itself', 'rows=0', p[6], format('select 1 from resolutions where session_id=%L', trial)),
  (85, 'trial: no resolution by hand', 'trial_has_no_resolutions', p[6], format('insert into resolutions(session_id,term_id,number,signature,title) values(%L,%L,9999,''x'',''x'')', trial, v_term)),
  (86, 'trial: notifies who said yes, not who said no', 'ok', p[6], format('with c as materialized (select sub_endpoint e from claim_push_broadcast(''session_opened'',%L)) select 1 where exists(select 1 from c where e=''probe-yes'') and not exists(select 1 from c where e=''probe-no'')', trial)),
  (87, 'real sitting: notifies both', 'ok', p[6], format('with c as materialized (select sub_endpoint e from claim_push_broadcast(''session_opened'',%L)) select 1 where (select count(*) from c where e in (''probe-yes'',''probe-no''))=2', s[1])),
  (88, 'trial: councillor deletes it', 'not_authorized', p[1], format('select delete_trial_session(%L)', trial)),
  (89, 'trial: inactive mandate deletes it', 'not_authorized', p[4], format('select delete_trial_session(%L)', trial)),
  (90, 'trial: chair of another term deletes it', 'not_authorized', p[2], format('select delete_trial_session(%L)', trial)),
  (91, 'trial: chair deletes a real sitting', 'not_a_trial', p[6], format('select delete_trial_session(%L)', s[1])),
  (92, 'trial: chair deletes it', 'ok', p[6], format('select delete_trial_session(%L)', trial)),
  (93, 'trial: gone', 'rows=0', p[6], format('select 1 from sessions where id=%L', trial)),
  (94, 'real sitting: still there', 'ok', p[6], format('select 1 from sessions where id=%L', s[1]));

  -- Tasks: person 1 is responsible, person 9 is the term's chair, person 2 chairs another term.
  update mandates set role = 'chair' where id = m[9];
  insert into tasks (term_id, title, assignee_mandate_id, due_on) values (v_term, 'probe', m[1], current_date) returning id into tk;
  insert into tasks (term_id, title) values (v_old, 'probe old') returning id into oldt;
  insert into push_events (event, target_id) values ('task_today', tk);

  insert into cases (n, step, expected, uid, q) values
  (100, 'task: councillor reads', 'ok', p[5], format('select 1 from tasks where id=%L', tk)),
  (101, 'task: inactive mandate reads', 'rows=0', p[4], format('select 1 from tasks where id=%L', tk)),
  (102, 'task: another term''s task', 'rows=0', p[5], format('select 1 from tasks where id=%L', oldt)),
  (103, 'task: councillor adds', 'row-level security', p[5], format('insert into tasks(term_id,title) values(%L,''x'')', v_term)),
  (104, 'task: responsible person moves the deadline', 'rows=0', p[1], format('update tasks set due_on=due_on+30 where id=%L', tk)),
  (105, 'task: chair of another term edits', 'rows=0', p[2], format('update tasks set title=''x'' where id=%L', tk)),
  (106, 'task: someone else sets the status', 'not_authorized', p[5], format('select set_task_status(%L,''done'',null)', tk)),
  (107, 'task: inactive mandate sets the status', 'not_authorized', p[4], format('select set_task_status(%L,''done'',null)', tk)),
  (108, 'task: chair of another term sets the status', 'not_authorized', p[2], format('select set_task_status(%L,''done'',null)', tk)),
  (109, 'task: responsible person sets the status', 'ok', p[1], format('select set_task_status(%L,''done'','' sent '')', tk)),
  (110, 'task: done with date and note', 'ok', p[1], format('select 1 from tasks where id=%L and status=''done'' and done_at is not null and status_note=''sent''', tk)),
  (111, 'task: chair adds', 'ok', p[9], format('insert into tasks(term_id,title,assignee_mandate_id) values(%L,''x'',%L)', v_term, m[2])),
  (112, 'task: person with a revoked mandate', 'task_other_term', p[9], format('insert into tasks(term_id,title,assignee_mandate_id) values(%L,''x'',%L)', v_term, m[4])),
  (113, 'task: person from another term', 'task_other_term', p[9], format('insert into tasks(term_id,title,assignee_mandate_id) values(%L,''x'',%L)', v_term, oldm)),
  (114, 'task: chair moves the deadline', 'ok', p[9], format('update tasks set due_on=due_on+30 where id=%L', tk));

  -- A public stream with an unannounced result and an agenda item the KR hasn't approved.
  insert into sessions (organ_id, term_id, title, scheduled_at, status, stream_url)
  values (v_organ, v_term, 'probe stream', now(), 'in_progress', 'https://youtu.be/aaaaaaaaaaa') returning id into st;
  str := st;
  insert into agenda_items (session_id, position, title) values (st, 1, 'probe hidden') returning id into x;
  update agenda_items set approval_status = 'pending', status = 'in_progress' where id = x;
  insert into votes (session_id, title, status, result, results_announced_at) values
    (st, 'probe public', 'closed', 'passed', now()), (st, 'probe unannounced', 'closed', 'rejected', null);
  insert into cases (n, step, expected, uid, q) values
  (130, 'election: chair changes the rule', 'vote_results_read_only', p[6], format('update votes set election_rule=''absolute'' where id=%L', v[1])),
  (131, 'stream state: none without a stream', 'ok', p[6], format('select 1 where broadcast_state(%L) is null', s[1])),
  (132, 'stream state: only what is public', 'ok', p[5], format('select 1 where broadcast_state(%L)#>>''{result,title}''=''probe public'' and broadcast_state(%L)::text not like ''%%unannounced%%'' and broadcast_state(%L)::text not like ''%%hidden%%''', st, st, st));

  -- The organisation's Word template, and one of another organisation.
  insert into storage.objects (bucket_id, name) values
    ('templates', format('%s/probe.docx', v_org)), ('templates', format('%s/probe.docx', v_old));
  insert into cases (n, step, expected, uid, q) values
  (120, 'template: councillor reads', 'ok', p[5], format('select 1 from storage.objects where bucket_id=''templates'' and name=''%s/probe.docx''', v_org)),
  (121, 'template: inactive mandate reads', 'rows=0', p[4], format('select 1 from storage.objects where bucket_id=''templates'' and name=''%s/probe.docx''', v_org)),
  (122, 'template: of another organisation', 'rows=0', p[5], format('select 1 from storage.objects where bucket_id=''templates'' and name=''%s/probe.docx''', v_old)),
  (123, 'template: councillor uploads', 'row-level security', p[5], format('insert into storage.objects(bucket_id,name) values(''templates'',''%s/x.docx'')', v_org)),
  (124, 'template: chair uploads', 'row-level security', p[9], format('insert into storage.objects(bucket_id,name) values(''templates'',''%s/x.docx'')', v_org)),
  (125, 'template: chair replaces', 'rows=0', p[9], format('update storage.objects set metadata=''{}'' where bucket_id=''templates'' and name=''%s/probe.docx''', v_org));
  insert into cases (n, step, expected, uid, aal, q) values
  (126, 'template: superadmin uploads', 'ok', sa, 'aal2', format('insert into storage.objects(bucket_id,name) values(''templates'',''%s/x.docx'')', v_org));

  insert into cases (n, step, expected, uid, aal, q) values
  (60, '2FA: KR without it must enroll', 'ok', p[7], 'aal1', 'select 1 where mfa_status()=''enroll'''),
  (61, '2FA: KR without it reads nothing', 'rows=0', p[7], 'aal1', format('select 1 from sessions where id=%L', s[1])),
  (62, '2FA: KR without it has no KR rights', 'rows=0', p[7], 'aal1', format('select 1 where user_is_term_kr(%L)', v_term)),
  (63, '2FA: KR with it reads', 'ok', p[7], 'aal2', format('select 1 from sessions where id=%L', s[1])),
  (64, '2FA: KR with it has KR rights', 'ok', p[7], 'aal2', format('select 1 where user_is_term_kr(%L)', v_term)),
  (65, '2FA: superadmin without it', 'rows=0', sa, 'aal1', 'select 1 where is_platform_admin()'),
  (66, '2FA: superadmin with it', 'ok', sa, 'aal2', 'select 1 where is_platform_admin()'),
  (67, '2FA: councillor needs none', 'ok', p[1], 'aal1', format('select 1 from sessions where id=%L', s[1])),
  (68, '2FA: councillor who has it owes the code', 'ok', p[8], 'aal1', 'select 1 where mfa_status()=''verify'''),
  (69, '2FA: ... reads nothing before the code', 'rows=0', p[8], 'aal1', format('select 1 from sessions where id=%L', s[1])),
  (70, '2FA: ... cannot vote before the code', 'mfa_required', p[8], 'aal1', format('select cast_ballot(%L,%L,''for'')', v[1], m[8])),
  (71, '2FA: ... votes after the code', 'ok', p[8], 'aal2', format('select cast_ballot(%L,%L,''for'')', v[1], m[8])),
  (133, 'backup code: not before the 2FA code', 'mfa_required', p[8], 'aal1', 'select create_mfa_backup_code()'),
  (134, 'backup code: created after it', 'ok', p[8], 'aal2', 'select 1 where set_config(''probe.code'', create_mfa_backup_code(), true) ~ ''^([2-9A-Z]{4}-){3}[2-9A-Z]{4}$'''),
  (135, 'backup code: table is closed', 'permission denied', p[8], 'aal2', 'select 1 from mfa_backup_codes'),
  (136, 'backup code: five misses', 'ok', p[8], 'aal1', 'select 1 from (select string_agg(use_mfa_backup_code(''X''), '','') a from generate_series(1,5)) q where a = ''invalid,invalid,invalid,invalid,invalid'''),
  (137, 'backup code: then even the right one waits', 'ok', p[8], 'aal1', 'select 1 where use_mfa_backup_code(current_setting(''probe.code'')) = ''locked'''),
  (138, 'backup code: someone without 2FA uses it', 'mfa_not_pending', p[1], 'aal1', 'select use_mfa_backup_code(current_setting(''probe.code''))'),
  (139, 'backup code: a new one', 'ok', p[8], 'aal2', 'select 1 where set_config(''probe.new'', create_mfa_backup_code(), true) <> '''''),
  (140, 'backup code: the old one is dead', 'ok', p[8], 'aal1', 'select 1 where use_mfa_backup_code(current_setting(''probe.code'')) = ''invalid'''),
  (141, 'backup code: works in lower case, without dashes', 'ok', p[8], 'aal1', 'select 1 where use_mfa_backup_code(lower(replace(current_setting(''probe.new''), ''-'', '' ''))) = ''ok'''),
  (142, 'backup code: the password is enough now', 'ok', p[8], 'aal1', format('select 1 from sessions where id=%L', s[1])),
  (143, 'backup code: used up', 'mfa_not_pending', p[8], 'aal1', 'select use_mfa_backup_code(current_setting(''probe.new''))'),
  (144, 'backup code: gone with the factor', 'ok', p[8], 'aal1', 'select 1 where not has_mfa_backup_code()');

  -- Public portal: person 1 stands for any visitor, the functions ignore who asks.
  update organizations set portal_sections = '{}' where id = v_org;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, mode, location)
  values (v_organ, v_term, 'probe portal', now() + interval '1 day', 'scheduled', 'hybrid', 'https://zoom.us/j/1') returning id into st;
  insert into agenda_items (session_id, position, title, approval_status) values (st, 1, 'probe portal pending', 'pending'), (st, 2, 'probe portal ok', 'approved');
  update agenda_items set approval_status = 'pending' where session_id = st and position = 1;
  update agenda_items set approval_status = 'approved' where session_id = st and position = 2;
  insert into votes (session_id, title, status, vote_type, vote_kind, result) values (st, 'probe unannounced', 'closed', 'open', 'motion', 'passed');
  insert into protocols (session_id, body, status) values (st, 'probe draft', 'draft');
  select slug into slg from organizations where id = v_org;
  insert into cases (n, step, expected, uid, aal, q) values
  (146, 'portal: off by default', 'ok', p[1], 'aal1', format('select 1 where public_portal(%L) is null and public_sitting(%L,%L) is null', slg, slg, st)),
  (147, 'portal: councillor turns it on', 'rows=0', p[1], 'aal1', format('update organizations set portal_sections=''{members}'' where id=%L', v_org)),
  (148, 'portal: admin turns members on', 'ok', sa, 'aal2', format('update organizations set portal_sections=''{members}'' where id=%L', v_org)),
  (149, 'portal: only members, no e-mails', 'ok', p[1], 'aal1', format('select 1 where public_portal(%L)->''members'' <> ''[]'' and public_portal(%L)->>''sittings'' is null and public_portal(%L)::text !~ ''@'' and public_sitting(%L,%L) is null', slg, slg, slg, slg, st)),
  (150, 'portal: admin turns sittings on', 'ok', sa, 'aal2', format('update organizations set portal_sections=''{sittings,protocols}'' where id=%L', v_org)),
  (151, 'portal: no members now, no trial, no circular vote', 'ok', p[1], 'aal1', format('select 1 where public_portal(%L)->>''members'' is null and public_portal(%L)::text like ''%%probe portal%%'' and public_portal(%L)::text not like ''%%rehearsal%%'' and public_portal(%L)::text not like ''%%'' || %L || ''%%''', slg, slg, slg, slg, s[4])),
  (152, 'portal: no meeting link', 'ok', p[1], 'aal1', format('select 1 where public_portal(%L)::text !~ ''zoom'' and public_sitting(%L,%L)::text !~ ''zoom''', slg, slg, st)),
  (153, 'portal: approved agenda only, nothing unannounced, no draft protocol', 'ok', p[1], 'aal1', format('select 1 from public_sitting(%L,%L) x where x::text like ''%%probe portal ok%%'' and x::text !~ ''pending|unannounced|probe draft''', slg, st)),
  (154, 'portal: trial sitting by its address', 'ok', p[1], 'aal1', format('select 1 where public_sitting(%L,%L) is null', slg, trial)),
  (155, 'portal: sitting under another council', 'ok', p[1], 'aal1', format('select 1 where public_sitting(''no-such'',%L) is null', st));

  -- Search. Person 4's mandate is inactive, so they are a visitor here.
  insert into resolutions (session_id, term_id, org_id, number, signature, title, body, status) values
    (s[1], v_term, v_org, 9001, 'probe/9001', 'przyjęcia budżetu Żółwionaliów', 'Rada kupuje latawce.', 'adopted'),
    (s[1], v_old, v_org, 9002, 'probe/9002', 'przyjęcia budżetu Żółwionaliów dawnych', '', 'published');
  insert into cases (n, step, expected, uid, q) values
  (156, 'search: other endings, no diacritics, every term', 'rows=2', p[1], format('select 1 from find_resolutions(%L,''zolwionalia budzet'') where signature like ''probe/%%''', slg)),
  (157, 'search: a word from the body', 'ok', p[1], format('select 1 from find_resolutions(%L,''latawiec latawce'') where signature like ''probe/%%''', slg)),
  (158, 'search: by signature', 'ok', p[1], format('select 1 from find_resolutions(%L,''probe/9001'')', slg)),
  (159, 'search: common words alone do not bring in the rest', 'rows=0', p[1], format('select 1 from find_resolutions(%L,''przyjęcia regulaminu akwarium'') where signature like ''probe/%%''', slg)),
  (160, 'search: inactive mandate sees published only', 'ok', p[4], format('select 1 from (select string_agg(signature,'','') x from find_resolutions(%L,''żółwionalia'')) q where x = ''probe/9002''', slg)),
  (161, 'search: member on the public page sees published only', 'ok', p[1], format('select 1 from (select string_agg(signature,'','') x from find_resolutions(%L,''żółwionalia'',10,true)) q where x = ''probe/9002''', slg));

  -- Petitions: person 1 is any student, person 9 the chair (role set above).
  insert into petitions (org_id, title, body, contact) values (v_org, 'probe petition', 'probe petition body text', 'probe contact') returning id into pt;
  insert into petitions (org_id, title, body, contact, status, closed_at) values (v_org, 'probe closed', 'probe petition body text', 'old contact', 'rejected', now() - interval '31 days') returning id into pc;
  perform forget_petition_contacts();
  insert into cases (n, step, expected, uid, aal, q) values
  (162, 'petitions: off, nobody submits', 'petitions_off', p[1], 'aal1', format('select submit_petition(%L,''probe sent'',''twenty characters or more'')', slg)),
  (163, 'petitions: off, nothing public', 'rows=0', p[1], 'aal1', format('select 1 where public_petitions(%L) is not null', slg)),
  (164, 'petitions: turned on', 'ok', sa, 'aal2', format('update organizations set portal_sections=''{petitions}'' where id=%L', v_org)),
  (165, 'petitions: a student submits', 'ok', p[1], 'aal1', format('select submit_petition(%L,''probe sent'',''twenty characters or more'')', slg)),
  (166, 'petitions: waiting ones are not public', 'ok', p[1], 'aal1', format('select 1 where public_petitions(%L)::text not like ''%%probe%%''', slg)),
  (167, 'petitions: nobody supports a waiting one', 'petition_not_open', p[1], 'aal1', format('select support_petition(%L,gen_random_uuid())', pt)),
  (168, 'petitions: councillor reads the queue', 'rows=0', p[1], 'aal1', format('select 1 from petitions where id=%L', pt)),
  (169, 'petitions: inactive mandate reads the queue', 'rows=0', p[4], 'aal1', format('select 1 from petitions where id=%L', pt)),
  (170, 'petitions: councillor publishes', 'not_authorized', p[1], 'aal1', format('select decide_petition(%L,''published'')', pt)),
  (171, 'petitions: chair reads', 'ok', p[9], 'aal1', format('select 1 from petitions where id=%L and contact=''probe contact''', pt)),
  (172, 'petitions: chair rewrites the text', 'permission denied', p[9], 'aal1', format('update petitions set body=''something else entirely'' where id=%L', pt)),
  (173, 'petitions: answered before published', 'wrong_step', p[9], 'aal1', format('select decide_petition(%L,''answered'',''x'')', pt)),
  (174, 'petitions: chair publishes', 'ok', p[9], 'aal1', format('select decide_petition(%L,''published'')', pt)),
  (175, 'petitions: public, without the contact', 'ok', p[1], 'aal1', format('select 1 from public_petitions(%L) x where x::text like ''%%probe petition%%'' and x::text not like ''%%contact%%''', slg)),
  (176, 'petitions: support', 'ok', p[1], 'aal1', format('select support_petition(%L,''00000000-0000-4000-8000-000000000001'')', pt)),
  (177, 'petitions: again from the same browser', 'ok', p[1], 'aal1', format('select support_petition(%L,''00000000-0000-4000-8000-000000000001'')', pt)),
  (178, 'petitions: counted once', 'ok', p[1], 'aal1', format('select 1 where public_petitions(%L,%L,''00000000-0000-4000-8000-000000000001'')->''petitions''->0 @> ''{"supports":1,"supported":true}''', slg, pt)),
  (179, 'petitions: supports table is closed', 'permission denied', p[9], 'aal1', 'select 1 from petition_supports'),
  (180, 'petitions: councillor sets the sitting', 'not_authorized', p[1], 'aal1', format('select set_petition_sitting(%L,%L)', pt, st)),
  (181, 'petitions: chair, a trial sitting', 'not_authorized', p[9], 'aal1', format('select set_petition_sitting(%L,%L)', pt, trial)),
  (182, 'petitions: chair, a real one', 'ok', p[9], 'aal1', format('select set_petition_sitting(%L,%L)', pt, st)),
  (183, 'petitions: sitting stays hidden while sittings are off', 'ok', p[1], 'aal1', format('select 1 where public_petitions(%L,%L)->''petitions''->0->>''sitting'' is null', slg, pt)),
  (184, 'petitions: answer needs words', 'answer_required', p[9], 'aal1', format('select decide_petition(%L,''answered'','' '')', pt)),
  (185, 'petitions: answered', 'ok', p[9], 'aal1', format('select decide_petition(%L,''answered'',''probe answer'')', pt)),
  (186, 'petitions: no support afterwards', 'petition_not_open', p[1], 'aal1', format('select support_petition(%L,gen_random_uuid())', pt)),
  (187, 'petitions: old contacts are gone', 'ok', p[9], 'aal1', format('select 1 from petitions where id=%L and contact is null', pc)),
  (188, 'petitions: only the cron clears contacts', 'permission denied', p[9], 'aal1', 'select forget_petition_contacts()');

  -- 062. Sitting 3 has nowhere near a quorum; stq is a small one that has it. Both are chaired by person 6.
  update sessions set chaired_by = p[6] where id = s[3];
  insert into sessions (organ_id, term_id, title, scheduled_at, status, attendance_mode, chaired_by, trial_seats)
  values (v_organ, v_term, 'quorum', now(), 'in_progress', 'chair', p[6], 3) returning id into stq;
  insert into attendance (session_id, mandate_id, status) values (stq, m[1], 'present'), (stq, m[5], 'late');
  insert into votes (session_id, title, status, vote_type, vote_kind) values (stq, 'probe', 'open', 'secret', 'election') returning id into vq;
  insert into cases (n, step, expected, uid, aal, q) values
  (189, 'election quorum: chair ends it without one', 'ok', p[6], 'aal1', format('select tally_vote(%L)', v[3])),
  (190, 'election quorum: hidden from the chair until announced', 'ok', p[6], 'aal1', format('select 1 from votes where id=%L and status=''closed'' and result is null and results_announced_at is null', v[3])),
  (191, 'election quorum: chair announces', 'not_authorized', p[6], 'aal1', format('select announce_vote_results(%L)', v[3])),
  (192, 'election quorum: KR announces', 'ok', p[7], 'aal2', format('select announce_vote_results(%L)', v[3])),
  (193, 'election quorum: no quorum, so not valid', 'ok', p[1], 'aal1', format('select 1 from votes where id=%L and result=''no_quorum'' and results_announced_at is not null', v[3])),
  (194, 'election quorum: chair ends one that has it', 'ok', p[6], 'aal1', format('select tally_vote(%L)', vq)),
  (195, 'election quorum: KR announces it', 'ok', p[7], 'aal2', format('select announce_vote_results(%L)', vq)),
  (196, 'election quorum: valid, no result code', 'ok', p[1], 'aal1', format('select 1 from votes where id=%L and result is null and total_eligible=2 and results_announced_at is not null', vq)),
  (197, 'protocol: councillor, draft', 'rows=0', p[1], 'aal1', format('select 1 from protocols where session_id=%L', st)),
  (198, 'protocol: KR, draft', 'rows=0', p[7], 'aal2', format('select 1 from protocols where session_id=%L', st)),
  (199, 'protocol: chair, draft', 'ok', p[9], 'aal1', format('select 1 from protocols where session_id=%L', st)),
  (200, 'protocol: chair sends it for review', 'ok', p[9], 'aal1', format('update protocols set status=''review'' where session_id=%L', st)),
  (201, 'protocol: councillor, in review', 'rows=0', p[1], 'aal1', format('select 1 from protocols where session_id=%L', st)),
  (202, 'protocol: chair approves', 'ok', p[9], 'aal1', format('update protocols set status=''approved'' where session_id=%L', st)),
  (203, 'protocol: councillor, approved', 'ok', p[1], 'aal1', format('select 1 from protocols where session_id=%L', st)),
  (204, 'protocol: inactive mandate, approved', 'rows=0', p[4], 'aal1', format('select 1 from protocols where session_id=%L', st)),
  (205, 'notes: councillor writes', 'not_authorized', p[1], 'aal1', format('select set_item_notes(%L,''x'')', appr)),
  (206, 'notes: chair of the sitting writes', 'ok', p[6], 'aal1', format('select set_item_notes(%L,''probe note'')', appr)),
  (207, 'notes: chair reads', 'ok', p[6], 'aal1', format('select 1 from protocol_notes where agenda_item_id=%L and body=''probe note''', appr)),
  (208, 'notes: councillor reads', 'rows=0', p[1], 'aal1', format('select 1 from protocol_notes where agenda_item_id=%L', appr)),
  (209, 'notes: not in the live state', 'ok', p[1], 'aal1', format('select 1 where live_state(%L)::text !~ ''probe note''', s[1])),
  (210, 'notes: direct write', 'permission denied', p[6], 'aal1', format('update protocol_notes set body=''y'' where agenda_item_id=%L', appr)),
  (211, 'circular: councillor creates', 'not_authorized', p[1], 'aal1', format('select create_circular_vote(%L,''probe circular'','''',false,now()+interval ''1 day'')', slg)),
  (212, 'circular: deadline too soon', 'deadline_too_soon', p[9], 'aal1', format('select create_circular_vote(%L,''probe circular'','''',false,now())', slg)),
  (213, 'circular: chair creates', 'ok', p[9], 'aal1', format('select create_circular_vote(%L,''probe circular'',''text'',true,now()+interval ''1 day'')', slg)),
  (214, 'circular: complete, and nothing left of the refused ones', 'ok', p[1], 'aal1', 'select 1 from sessions x join agenda_items a on a.session_id=x.id join votes w on w.agenda_item_id=a.id where x.title=''probe circular'' and w.status=''open'' and w.vote_type=''secret''');

  -- 063. sc is a coming sitting chaired by person 6; ex is under way, its chair (person 4) lost the mandate.
  insert into sessions (organ_id, term_id, title, scheduled_at, status, attendance_mode, chaired_by, location)
  values (v_organ, v_term, 'probe moved', now() + interval '2 days', 'scheduled', 'self', p[6], 'probe room') returning id into sc;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, attendance_mode, chaired_by, protocol_by)
  values (v_organ, v_term, 'probe ex', now(), 'in_progress', 'self', p[4], p[4]) returning id into ex;
  insert into session_rsvps (session_id, mandate_id, status, note) values (sc, m[1], 'yes', null), (sc, m[2], 'no', 'probe reason');
  insert into push_events (event, target_id) values ('reminder_tomorrow', sc);
  insert into polls (term_id, title, hide_names) values (v_term, 'probe', true) returning id into pl;
  insert into poll_options (poll_id, label) values (pl, 'probe') returning id into x;
  insert into poll_answers (poll_id, option_id, mandate_id) values (pl, x, m[1]);
  insert into cases (n, step, expected, uid, q) values
  (215, 'change: councillor', 'not_authorized', p[1], format('select change_session(%L,''x'',now()+interval ''3 days'',null,''remote'')', sc)),
  (216, 'change: inactive mandate', 'not_authorized', p[4], format('select change_session(%L,''x'',now()+interval ''3 days'',null,''remote'')', sc)),
  (217, 'change: chair of another term', 'not_authorized', p[2], format('select change_session(%L,''x'',now()+interval ''3 days'',null,''remote'')', sc)),
  (218, 'change: to a past date', 'date_in_past', p[6], format('select change_session(%L,''x'',now()-interval ''1 day'',null,''remote'')', sc)),
  (219, 'change: past the function', 'use_change_session', p[6], format('update sessions set scheduled_at=now()+interval ''9 days'' where id=%L', sc)),
  (220, 'change: only the place, not moved', 'ok', p[6], format('select 1 where not change_session(%L,''probe moved'',(select scheduled_at from sessions where id=%L),''probe hall'',''hybrid'')', sc, sc)),
  (221, 'answers: they stay', 'rows=2', p[1], format('select 1 from session_rsvp_list(%L)', sc)),
  (222, 'answers: councillor sees no reason', 'ok', p[1], format('select 1 from session_rsvp_list(%L) where status=''no'' and note is null', sc)),
  (223, 'answers: chair sees it', 'ok', p[6], format('select 1 from session_rsvp_list(%L) where note=''probe reason''', sc)),
  (224, 'answers: its author sees it', 'ok', p[2], format('select 1 from session_rsvp_list(%L) where note=''probe reason''', sc)),
  (225, 'answers: inactive mandate', 'rows=0', p[4], format('select 1 from session_rsvp_list(%L)', sc)),
  (226, 'answers: the table shows only one''s own', 'ok', p[1], format('select 1 from session_rsvps where session_id=%L', sc)),
  (227, 'change: moved', 'ok', p[6], format('select 1 where change_session(%L,''probe moved'',now()+interval ''3 days'',''probe hall'',''hybrid'')', sc)),
  (228, 'change: everyone answers again', 'rows=0', p[6], format('select 1 from session_rsvps where session_id=%L', sc)),
  (229, 'change: councillor notifies', 'rows=0', p[1], format('select 1 from claim_push_broadcast(''session_changed'',%L)', sc)),
  (230, 'change: chair notifies', 'ok', p[6], format('with c as materialized (select sub_endpoint e from claim_push_broadcast(''session_changed'',%L)) select 1 where (select count(*) from c where e in (''probe-yes'',''probe-no''))=2', sc)),
  (231, 'change: a sitting under way', 'session_started', p[6], format('select change_session(%L,''x'',now()+interval ''3 days'',null,''remote'')', s[1])),
  (232, 'cancel: councillor', 'not_authorized', p[1], format('select cancel_session(%L,true)', sc)),
  (233, 'cancel: inactive mandate', 'not_authorized', p[4], format('select cancel_session(%L,true)', sc)),
  (234, 'cancel: chair of another term', 'not_authorized', p[2], format('select cancel_session(%L,true)', sc)),
  (235, 'cancel: chair', 'ok', p[6], format('select cancel_session(%L,true,''probe why'')', sc)),
  (236, 'cancel: councillor reads why', 'ok', p[1], format('select 1 from sessions where id=%L and status=''cancelled'' and cancel_reason=''probe why''', sc)),
  (237, 'cancel: it cannot start', 'session_status_order', p[6], format('update sessions set status=''in_progress'' where id=%L', sc)),
  (238, 'cancel: chair adds an item meanwhile', 'ok', p[6], format('insert into agenda_items(session_id,position,title) values(%L,1,''probe late'')', sc)),
  (239, 'cancel: ... it waits for the KR', 'ok', p[6], format('select 1 from agenda_items where session_id=%L and approval_status=''pending''', sc)),
  (240, 'cancel: brought back', 'ok', p[6], format('select cancel_session(%L,false)', sc)),
  (241, 'cancel: brought back twice', 'wrong_step', p[6], format('select cancel_session(%L,false)', sc)),
  (242, 'cancel: a sitting under way', 'wrong_step', p[6], format('select cancel_session(%L,true)', s[1])),
  (243, 'sitting: into another kind', 'session_identity_read_only', p[6], format('update sessions set kind=''circular'' where id=%L', sc)),
  (244, 'sitting: closed over an open vote', 'vote_still_open', p[6], format('update sessions set status=''protocol_pending'' where id=%L', s[1])),
  (245, 'former chair: ends the sitting', 'rows=0', p[4], format('update sessions set status=''closed'' where id=%L', ex)),
  (246, 'former chair: takes a resolution number', 'not_authorized', p[4], format('select next_resolution_number(%L)', v_term)),
  (247, 'former protokolant: no protocol rights', 'rows=0', p[4], format('select 1 where user_can_write_protocol(%L)', ex)),
  (248, 'vote: a second one at the same time', 'votes_one_open_per_session', p[6], format('insert into votes(session_id,title,status) values(%L,''x'',''open'')', s[1])),
  (249, 'vote: before the sitting', 'session_not_live', p[6], format('insert into votes(session_id,title,status) values(%L,''x'',''open'')', sc)),
  (250, 'vote: question changed while voting', 'vote_results_read_only', p[6], format('update votes set title=''other'' where id=%L', v[1])),
  (251, 'vote: two thirds, nobody votes', 'ok', p[6], format('insert into votes(id,session_id,title,status,threshold) values(''00000000-0000-4000-8000-000000000251'',%L,''probe 2/3'',''open'',''two_thirds'')', stq)),
  (252, 'vote: ... ended', 'ok', p[6], 'select tally_vote(''00000000-0000-4000-8000-000000000251'')'),
  (255, 'election: opened', 'ok', p[6], format('insert into votes(id,session_id,title,status,vote_type,vote_kind) values(''00000000-0000-4000-8000-000000000255'',%L,''x'',''open'',''secret'',''election'')', stq)),
  (256, 'election: with a candidate', 'ok', p[6], 'insert into vote_candidates(id,vote_id,name) values(''00000000-0000-4000-8000-000000000256'',''00000000-0000-4000-8000-000000000255'',''probe'')'),
  (257, 'election: candidate removed', 'candidates_fixed', p[6], 'delete from vote_candidates where id=''00000000-0000-4000-8000-000000000256'''),
  (258, 'election: candidate renamed', 'candidates_fixed', p[6], 'update vote_candidates set name=''other'' where id=''00000000-0000-4000-8000-000000000256'''),
  (259, 'election: a ballot', 'ok', p[1], format('select cast_election_ballots(''00000000-0000-4000-8000-000000000255'',%L,array[''00000000-0000-4000-8000-000000000256'']::uuid[])', m[1])),
  (260, 'election: candidate added after it', 'candidates_fixed', p[6], 'insert into vote_candidates(vote_id,name) values(''00000000-0000-4000-8000-000000000255'',''late'')'),
  (261, 'presence: before the sitting', 'row-level security', p[1], format('insert into attendance(session_id,mandate_id,status) values(%L,%L,''present'')', sc, m[1])),
  (262, 'presence: during it', 'ok', p[1], format('insert into attendance(session_id,mandate_id,status) values(%L,%L,''present'')', ex, m[1])),
  (263, 'floor: before the sitting', 'row-level security', p[1], format('insert into floor_requests(session_id,mandate_id,kind) values(%L,%L,''speak'')', sc, m[1])),
  (264, 'log: councillor who chaired another term', 'rows=0', p[2], 'select 1 from audit_log limit 1'),
  (265, 'log: chair', 'ok', p[9], 'select 1 from audit_log limit 1'),
  (266, 'poll: names shown after all', 'poll_names_hidden', p[9], format('update polls set hide_names=false where id=%L', pl)),
  (267, 'poll: an answered option reworded', 'poll_answered', p[9], format('update poll_options set label=''other'' where poll_id=%L', pl)),
  (268, 'poll: closed', 'ok', p[9], format('update polls set closed_at=now() where id=%L', pl)),
  (269, 'agenda order: councillor', 'not_authorized', p[1], format('select order_agenda(%L,array[%L,%L]::uuid[])', s[1], appr, pend)),
  (270, 'agenda order: an item missing', 'agenda_changed_meanwhile', p[6], format('select order_agenda(%L,array[%L]::uuid[])', s[1], appr)),
  (271, 'agenda order: chair', 'ok', p[6], format('select order_agenda(%L,array[%L,%L]::uuid[])', s[1], appr, pend)),
  (272, 'agenda order: changed', 'ok', p[6], format('select 1 from agenda_items where id=%L and position=2', pend)),
  (273, 'stream page: no place', 'ok', p[4], format('select 1 where public_stream(%L)->>''title''=''probe stream'' and public_stream(%L)->>''location'' is null', str, str)),
  (274, 'stream page: a sitting without a stream', 'ok', p[4], format('select 1 where public_stream(%L) is null', s[1])),
  (275, 'stream page: the row itself', 'rows=0', p[4], format('select 1 from sessions where id=%L', str)),
  (278, 'portal: sitting called off', 'ok', p[9], format('select cancel_session(%L,true,''probe secret reason'')', st)),
  (279, 'portal: says so, without the reason', 'ok', p[1], format('select 1 from (select public_portal(%L)::text a, public_sitting(%L,%L)::text b) q where a like ''%%"cancelled"%%'' and b like ''%%"cancelled"%%'' and a||b not like ''%%secret reason%%''', slg, slg, st));
  insert into cases (n, step, expected, uid, aal, q) values
  (253, 'vote: ... KR announces', 'ok', p[7], 'aal2', 'select announce_vote_results(''00000000-0000-4000-8000-000000000251'')'),
  (254, 'vote: ... not passed', 'ok', p[7], 'aal2', 'select 1 from votes where id=''00000000-0000-4000-8000-000000000251'' and result=''rejected'''),
  (277, 'portal: sittings on', 'ok', sa, 'aal2', format('update organizations set portal_sections=''{sittings}'' where id=%L', v_org));
end $$;

set local role authenticated;
do $$
declare c record; g text; k int;
begin
  for c in select * from cases order by n loop
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated', 'aal', c.aal)::text, true);
    begin
      execute c.q;
      get diagnostics k = row_count;
      g := case when k = 1 then 'ok' else 'rows=' || k end;
    exception when others then g := sqlerrm;
    end;
    insert into probe_out values (c.n, c.step, c.expected, g, position(c.expected in g) > 0);
  end loop;
end $$;
reset role;

-- A change of term, in a made-up council (migration 065). 1 admin, 2 chair, 3 councillor, 5 KR.
do $$
declare
  a uuid; b uuid; c uuid; d uuid; org uuid; org_an uuid; t1 uuid; ma uuid; mb uuid; mc uuid; md uuid; other uuid;
  done uuid; nxt uuid; live uuid; res uuid; k1 uuid; k2 uuid; newt text; r record;
begin
  select uid into a from cases where n = 1; select uid into b from cases where n = 2;
  select uid into c from cases where n = 3; select uid into d from cases where n = 6;
  select id into other from mandates where profile_id = c and is_active limit 1;
  insert into organizations (name, slug) values ('probe', 'probe-term') returning id into org;
  insert into organs (org_id, name, short_name, total_seats) values (org, 'probe', 'P', 5) returning id into org_an;
  insert into terms (organ_id, label, starts_at, ends_at, is_active) values (org_an, 'T1', '2025-10-01', '2026-09-30', true) returning id into t1;
  insert into mandates (term_id, profile_id, role) values (t1, a, 'admin') returning id into ma;
  insert into mandates (term_id, profile_id, role) values (t1, b, 'chair') returning id into mb;
  insert into mandates (term_id, profile_id, role) values (t1, c, 'member') returning id into mc;
  insert into mandates (term_id, profile_id, role) values (t1, d, 'auditor') returning id into md;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, chaired_by) values (org_an, t1, 'done', now(), 'protocol_pending', b) returning id into done;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, chaired_by, protocol_by) values (org_an, t1, 'next', now() + interval '9 days', 'scheduled', b, c) returning id into nxt;
  insert into sessions (organ_id, term_id, title, scheduled_at, status) values (org_an, t1, 'live', now(), 'in_progress') returning id into live;
  insert into protocols (session_id, body, status) values (done, 'probe', 'draft');
  insert into session_rsvps (session_id, mandate_id, status) values (nxt, mc, 'yes');
  insert into resolutions (session_id, term_id, number, signature, title, status) values (done, t1, 1, 'probe 1/T1/P', 'probe', 'adopted') returning id into res;
  insert into tasks (term_id, title, resolution_id, assignee_mandate_id) values (t1, 'stays with 3', res, mc) returning id into k1;
  insert into tasks (term_id, title, assignee_mandate_id) values (t1, 'loses 2', mb) returning id into k2;
  insert into polls (term_id, title) values (t1, 'probe');
  newt := format('(select id from terms where organ_id=%L and is_active)', org_an);

  for r in select * from (values
    (301, 'new term: chair may not', 'not_authorized', b, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, mb)),
    (302, 'new term: councillor may not', 'not_authorized', c, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, mc)),
    (303, 'new term: a sitting is under way', 'sitting_under_way', a, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, ma)),
    (304, 'new term: ... closed', 'ok', a, format('update sessions set status=''closed'' where id=%L', live)),
    (305, 'new term: the same label', 'label_taken', a, format('select start_term(%L,'' t1 '',''2026-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, ma)),
    (306, 'new term: dates', 'bad_dates', a, format('select start_term(%L,''T2'',''2025-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, ma)),
    (307, 'new term: admin leaves nobody', 'keep_yourself', a, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L]::uuid[])', t1, mc)),
    (308, 'new term: a mandate from elsewhere', 'bad_mandate', a, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L,%L]::uuid[])', t1, ma, other)),
    (309, 'new term: before it the chair manages', 'ok', b, format('select 1 where user_can_manage_session(%L) and user_can_manage_term(%L)', done, t1)),
    (310, 'new term: admin', 'ok', a, format('select start_term(%L,''T2'',''2026-10-01'',''2027-09-30'',9,array[%L,%L]::uuid[])', t1, ma, mc)),
    (311, 'new term: a second tap', 'term_not_active', a, format('select start_term(%L,''T3'',''2027-10-01'',''2028-09-30'',9,array[%L]::uuid[])', t1, ma)),
    (312, 'after: former chair sees no sittings', 'rows=0', b, format('select 1 from sessions where organ_id=%L', org_an)),
    (313, 'after: former chair, protocol', 'rows=0', b, format('update protocols set body=''x'' where session_id=%L', done)),
    (314, 'after: former chair has no rights left', 'ok', b, format('select 1 where not (user_can_manage_session(%1$L) or user_can_write_protocol(%1$L) or user_can_manage_term(%2$L) or user_in_term(%2$L))', done, t1)),
    (315, 'after: former KR has no rights left', 'ok', d, format('select 1 where not (user_is_term_kr(%L) or user_is_session_auditor(%L))', t1, done)),
    (316, 'after: former KR, log', 'rows=0', d, format('select 1 from audit_log where org_id=%L', org)),
    (317, 'after: admin finishes the old protocol', 'ok', a, format('update protocols set body=''y'' where session_id=%L', done)),
    (318, 'after: councillor reads the old sitting', 'ok', c, format('select 1 from sessions where id=%L', done)),
    (319, 'after: ... but not its draft protocol', 'rows=0', c, format('select 1 from protocols where session_id=%L', done)),
    (320, 'after: the coming sitting moved', 'ok', c, format('select 1 from sessions where id=%L and term_id=%s and chaired_by is null and protocol_by=%L', nxt, newt, c)),
    (321, 'after: ... without the old answers', 'rows=0', a, format('select * from session_rsvp_list(%L)', nxt)),
    (322, 'after: task with the same person', 'ok', c, format('select 1 from tasks k join mandates m on m.id=k.assignee_mandate_id where k.id=%L and k.term_id=%s and m.term_id=k.term_id and m.profile_id=%L and k.resolution_id=%L', k1, newt, c, res)),
    (323, 'after: its person reports', 'ok', c, format('select set_task_status(%L,''done'',''probe'')', k1)),
    (324, 'after: task without a person', 'ok', a, format('select 1 from tasks where id=%L and term_id=%s and assignee_mandate_id is null', k2, newt)),
    (325, 'after: a task can''t go back', 'task_other_term', a, format('update tasks set term_id=%L where id=%L', t1, k2)),
    (326, 'after: quorum of the old sitting', 'ok', a, format('select 1 where calculate_quorum(%L)->>''total_seats''=''5'' and calculate_quorum(%L)->>''total_seats''=''9''', done, nxt)),
    (327, 'after: the log', 'ok', a, format('select 1 from audit_log where org_id=%L and action=''term.started'' and metadata->>''people''=''2'' and metadata->>''sittings''=''1'' and metadata->>''tasks''=''2''', org)),
    (328, 'after: the old term is closed', 'ok', a, format('select 1 from terms where id=%L and not is_active and ends_at=''2026-09-30'' and total_seats=5', t1)),
    (329, 'after: no direct write to terms', 'rows=0', a, format('update terms set is_active=true where id=%L', t1))
  ) q(n, step, expected, uid, q) loop
    insert into cases (n, step, expected, uid, q, aal) values (r.n, r.step, r.expected, r.uid, r.q, 'aal2');
  end loop;
end $$;

set local role authenticated;
do $$
declare c record; g text; k int;
begin
  for c in select * from cases where n >= 301 order by n loop
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated', 'aal', c.aal)::text, true);
    begin
      execute c.q;
      get diagnostics k = row_count;
      g := case when k = 1 then 'ok' else 'rows=' || k end;
    exception when others then g := sqlerrm;
    end;
    insert into probe_out values (c.n, c.step, c.expected, g, position(c.expected in g) > 0);
  end loop;
end $$;
reset role;

-- Proposals and amendments (migration 066). 1 chair, 2 author, 3 councillor, 5 KR, 6 someone from outside.
do $$
declare
  a uuid; b uuid; c uuid; d uuid; z uuid; org uuid; org_an uuid; t1 uuid; mb uuid; mc uuid; nxt uuid; live uuid; t2 uuid; s2 uuid; i2 uuid; v2 uuid; m2 uuid; m3 uuid; it uuid; it2 uuid; am uuid; cs uuid; cv uuid; ps uuid; pa text; pb text; r record; px text; ax text;
begin
  select uid into a from cases where n = 1; select uid into b from cases where n = 2; select uid into c from cases where n = 3;
  select uid into d from cases where n = 6; select uid into z from cases where n = 253;
  insert into organizations (name, slug) values ('probe', 'probe-prop') returning id into org;
  insert into organs (org_id, name, short_name, total_seats) values (org, 'probe', 'P', 2) returning id into org_an;
  insert into terms (organ_id, label, starts_at, ends_at, is_active) values (org_an, 'T1', '2025-10-01', '2026-09-30', true) returning id into t1;
  insert into mandates (term_id, profile_id, role) values (t1, a, 'chair');
  insert into mandates (term_id, profile_id, role) values (t1, b, 'member') returning id into mb;
  insert into mandates (term_id, profile_id, role) values (t1, c, 'member') returning id into mc;
  insert into mandates (term_id, profile_id, role) values (t1, d, 'secretary');
  insert into sessions (organ_id, term_id, title, scheduled_at, status) values (org_an, t1, 'next', now() + interval '9 days', 'scheduled') returning id into nxt;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, opened_at) values (org_an, t1, 'live', now(), 'in_progress', now()) returning id into live;
  insert into agenda_items (session_id, position, title, item_type, description) values (live, 1, 'Budget', 'resolution', 'Rada daje 100 zł. Rada dziękuje.') returning id into it;
  insert into agenda_items (session_id, position, title, item_type) values (live, 2, 'Talk', 'discussion') returning id into it2;
  insert into attendance (session_id, mandate_id, status) values (live, mb, 'present'), (live, mc, 'present');
  -- Votes taken on paper (migration 070): 'Paper A' open, 'Paper B' secret, in a sitting of its own.
  insert into sessions (organ_id, term_id, title, scheduled_at, status, opened_at) values (org_an, t1, 'paper', now(), 'in_progress', now()) returning id into ps;
  insert into agenda_items (session_id, position, title, item_type) values (ps, 1, 'Paper A', 'resolution'), (ps, 2, 'Paper B', 'opinion'), (ps, 3, 'Paper C', 'discussion');
  insert into attendance (session_id, mandate_id, status) values (ps, mb, 'present'), (ps, mc, 'late');
  pa := '(select id from agenda_items where title=''Paper A'')'; pb := '(select id from agenda_items where title=''Paper B'')';
  -- A planned circular vote (migration 069) whose time has come, and one adopted without a resolution.
  insert into sessions (organ_id, term_id, kind, title, scheduled_at, status) values (org_an, t1, 'circular', 'plan due', now(), 'in_progress') returning id into cs;
  insert into votes (session_id, title, status, vote_type, vote_kind, opens_at, closes_at, makes_resolution)
  values (cs, 'plan due', 'pending', 'open', 'motion', now() - interval '1 minute', now() + interval '1 hour', false) returning id into cv;

  -- The same council type with a Komisja Rewizyjna (3): results wait for it. Two amendments, one ends level.
  insert into organs (org_id, name, short_name, total_seats) values (org, 'probe', 'P2', 2) returning id into org_an;
  insert into terms (organ_id, label, starts_at, ends_at, is_active) values (org_an, 'T1', '2025-10-01', '2026-09-30', true) returning id into t2;
  insert into mandates (term_id, profile_id, role) values (t2, a, 'chair'), (t2, c, 'auditor');
  insert into mandates (term_id, profile_id, role) values (t2, b, 'member') returning id into m2;
  insert into mandates (term_id, profile_id, role) values (t2, d, 'member') returning id into m3;
  insert into sessions (organ_id, term_id, title, scheduled_at, status, opened_at) values (org_an, t2, 'kr', now(), 'in_progress', now()) returning id into s2;
  insert into attendance (session_id, mandate_id, status) values (s2, m2, 'present'), (s2, m3, 'present');
  insert into agenda_items (session_id, position, title, item_type, description) values (s2, 1, 'Budget', 'resolution', 'one two') returning id into i2;
  update agenda_items set approval_status = 'approved' where id = i2;
  insert into amendments (agenda_item_id, mandate_id, no, old_text, new_text) values (i2, m2, 1, 'one', 'ONE') returning id into am;
  insert into votes (session_id, agenda_item_id, amendment_id, title, vote_type, vote_kind, status, opened_at) values (s2, i2, am, 'x', 'open', 'motion', 'open', now()) returning id into v2;
  -- Reminder about the next sitting: c has answered, b hasn't, d (secretary) isn't asked.
  insert into session_rsvps (session_id, mandate_id, status) values (nxt, mc, 'yes');
  insert into push_subscriptions (profile_id, endpoint, p256dh, auth) values (b, 'https://probe/b', 'x', 'x'), (c, 'https://probe/c', 'x', 'x'), (d, 'https://probe/d', 'x', 'x');
  px := format('(select id from proposals where term_id=%L and title=''probe'')', t1);
  ax := format('(select id from amendments where agenda_item_id=%L and no=%%s)', it);

  for r in select * from (values
    (401, 'proposal: author writes', 'ok', b, 'select save_proposal(''probe-prop'',null,''probe'',''text'',null)'),
    (402, 'proposal: empty text', 'text_required', b, 'select save_proposal(''probe-prop'',null,''x'','' '',null)'),
    (403, 'proposal: outsider writes', 'not_authorized', z, 'select save_proposal(''probe-prop'',null,''x'',''text'',null)'),
    (404, 'proposal: a draft is hidden, also from the chair', 'rows=0', a, format('select 1 from proposals where term_id=%L', t1)),
    (405, 'proposal: no direct write', 'permission denied', b, format('update proposals set status=''on_agenda'' where term_id=%L', t1)),
    (406, 'proposal: someone else shows it', 'not_authorized', c, format('select move_proposal(p.id,''open'') from (select %s as id) p', '(select ''00000000-0000-4000-8000-000000000001''::uuid)')),
    (407, 'proposal: author shows it', 'ok', b, format('select move_proposal(%s,''open'')', px)),
    (408, 'proposal: councillor supports', 'ok', c, format('select support_proposal(%s,true)', px)),
    (409, 'proposal: author doesn''t support', 'own_proposal', b, format('select support_proposal(%s,true)', px)),
    (410, 'proposal: secretary has no vote, no support', 'not_authorized', d, format('select support_proposal(%s,true)', px)),
    (411, 'proposal: outsider sees nothing', 'rows=0', z, format('select 1 from proposals where term_id=%L', t1)),
    (412, 'proposal: outsider sees no supporters', 'rows=0', z, 'select 1 from proposal_supports'),
    (413, 'proposal: councillor edits another''s', 'not_authorized', c, format('select save_proposal(''probe-prop'',%s,''probe'',''mine'',null)', px)),
    (414, 'proposal: a new text', 'ok', b, format('select save_proposal(''probe-prop'',%s,''probe'',''text 2'',''why'')', px)),
    (415, 'proposal: ... loses its support', 'rows=0', c, format('select 1 from proposal_supports where proposal_id=%s', px)),
    (416, 'proposal: chair before it is sent', 'wrong_step', a, format('select proposal_to_agenda(%s,%L)', px, nxt)),
    (417, 'proposal: author sends', 'ok', b, format('select move_proposal(%s,''submitted'')', px)),
    (418, 'proposal: then it is fixed', 'wrong_step', b, format('select save_proposal(''probe-prop'',%s,''probe'',''text 3'',null)', px)),
    (419, 'proposal: councillor to agenda', 'not_authorized', c, format('select proposal_to_agenda(%s,%L)', px, nxt)),
    (420, 'proposal: councillor declines', 'not_authorized', c, format('select move_proposal(%s,''declined'',''x'')', px)),
    (421, 'proposal: declined without a reason', 'answer_required', a, format('select move_proposal(%s,''declined'','' '')', px)),
    (422, 'proposal: into a sitting under way', 'bad_sitting', a, format('select proposal_to_agenda(%s,%L)', px, live)),
    (423, 'proposal: chair to agenda', 'ok', a, format('select proposal_to_agenda(%s,%L)', px, nxt)),
    (424, 'proposal: ... the item has its text', 'ok', c, format('select 1 from agenda_items where session_id=%L and description=''text 2'' and item_type=''resolution''', nxt)),
    (425, 'proposal: ... only once', 'wrong_step', a, format('select proposal_to_agenda(%s,%L)', px, nxt)),
    (430, 'amendment: councillor', 'ok', b, format('select propose_amendment(%L,''100 zł'',''200 zł'',null)', it)),
    (431, 'amendment: outsider', 'not_authorized', z, format('select propose_amendment(%L,''100 zł'',''200 zł'',null)', it)),
    (432, 'amendment: a passage that stands twice', 'text_changed', b, format('select propose_amendment(%L,''Rada'',''Zarząd'',null)', it)),
    (433, 'amendment: nothing changed', 'nothing_changed', b, format('select propose_amendment(%L,''100'',''100'',null)', it)),
    (434, 'amendment: to a talk', 'too_late', b, format('select propose_amendment(%L,''a'',''b'',null)', it2)),
    (435, 'amendment: second', 'ok', c, format('select propose_amendment(%L,'' Rada dziękuje.'','''',null)', it)),
    (436, 'amendment: third, same place', 'ok', c, format('select propose_amendment(%L,''100 zł'',''50 zł'',null)', it)),
    (437, 'amendment: outsider reads', 'rows=0', z, format('select 1 from amendments where agenda_item_id=%L', it)),
    (438, 'amendment: no direct write', 'permission denied', b, 'update amendments set status=''accepted'''),
    (439, 'amendment: the draft waits for them', 'amendments_first', a, format('insert into votes(session_id,agenda_item_id,title,status,vote_type,vote_kind) values(%L,%L,''x'',''open'',''open'',''motion'')', live, it)),
    (440, 'amendment: councillor opens the vote', 'row-level security', b, format('select open_amendment_vote(%s,''open'')', format(ax, 1))),
    (441, 'amendment: chair opens the vote', 'ok', a, format('select open_amendment_vote(%s,''open'')', format(ax, 1))),
    (442, 'amendment: the question is the change', 'ok', b, format('select 1 from votes where amendment_id=%s and question=''Zamiast „100 zł” wpisać „200 zł”?'' and title=''Poprawka 1: Budget''', format(ax, 1))),
    (443, 'amendment: not withdrawn during its vote', 'wrong_step', b, format('select drop_amendment(%s)', format(ax, 1))),
    (444, 'amendment: vote 1', 'ok', b, format('select cast_ballot((select id from votes where amendment_id=%s),%L,''for'')', format(ax, 1), mb)),
    (445, 'amendment: vote 2', 'ok', c, format('select cast_ballot((select id from votes where amendment_id=%s),%L,''for'')', format(ax, 1), mc)),
    (446, 'amendment: chair ends it', 'ok', a, format('select tally_vote((select id from votes where amendment_id=%s))', format(ax, 1))),
    (447, 'amendment: the text is changed', 'ok', c, format('select 1 from agenda_items where id=%L and description=''Rada daje 200 zł. Rada dziękuje.''', it)),
    (448, 'amendment: ... marked', 'ok', c, format('select 1 from amendments where id=%s and status=''accepted'' and applied', format(ax, 1))),
    (449, 'amendment: ... and no resolution of its own', 'rows=0', a, format('select 1 from resolutions where session_id=%L', live)),
    (450, 'amendment: the third no longer fits', 'text_changed', a, format('select open_amendment_vote(%s,''open'')', format(ax, 3))),
    (451, 'amendment: councillor drops another''s', 'not_authorized', b, format('select drop_amendment(%s)', format(ax, 3))),
    (452, 'amendment: chair passes over it', 'ok', a, format('select drop_amendment(%s)', format(ax, 3))),
    (453, 'amendment: author withdraws', 'ok', c, format('select drop_amendment(%s)', format(ax, 2))),
    (454, 'amendment: now the draft', 'ok', a, format('insert into votes(session_id,agenda_item_id,title,status,vote_type,vote_kind) values(%L,%L,''x'',''open'',''open'',''motion'')', live, it)),
    (455, 'amendment: too late', 'too_late', b, format('select propose_amendment(%L,''200 zł'',''300 zł'',null)', it)),
    (456, 'draft: vote 1', 'ok', b, format('select cast_ballot((select id from votes where agenda_item_id=%L and amendment_id is null),%L,''for'')', it, mb)),
    (457, 'draft: chair ends it', 'ok', a, format('select tally_vote((select id from votes where agenda_item_id=%L and amendment_id is null))', it)),
    (458, 'draft: the resolution has the changed text', 'ok', a, format('select 1 from resolutions where session_id=%L and body like ''%%200 zł%%''', live)),
    (459, 'topic: amendments', 'ok', b, format('select 1 where can_receive_topic(''amendments:'' || %L)', live)),
    (460, 'topic: amendments, outsider', 'rows=0', z, format('select 1 where can_receive_topic(''amendments:'' || %L)', live)),
    (461, 'summary: council', 'ok', c, format('select 1 where (term_summary(%L)->>''resolutions'')=''1'' and (term_summary(%L)->>''votes'')=''2''', t1, t1)),
    (462, 'summary: outsider', 'ok', z, format('select 1 where term_summary(%L) is null', t1)),
    (463, 'amendment + KR: vote', 'ok', b, format('select cast_ballot(%L,%L,''for'')', v2, m2)),
    (464, 'amendment + KR: chair ends it', 'ok', a, format('select tally_vote(%L)', v2)),
    (465, 'amendment + KR: nothing changes before the announcement', 'ok', b, format('select 1 from agenda_items where id=%L and description=''one two''', i2)),
    (466, 'amendment + KR: the draft still waits', 'amendments_first', a, format('insert into votes(session_id,agenda_item_id,title,status,vote_type,vote_kind) values(%L,%L,''x'',''open'',''open'',''motion'')', s2, i2)),
    (467, 'amendment + KR: announced', 'ok', c, format('select announce_vote_results(%L)', v2)),
    (468, 'amendment + KR: then the text changes', 'ok', b, format('select 1 from agenda_items where id=%L and description=''ONE two'' and approval_status=''approved''', i2)),
    (469, 'amendment + tie: second one', 'ok', b, format('select propose_amendment(%L,''two'',''2'',null)', i2)),
    (470, 'amendment + tie: chair opens', 'ok', a, format('select open_amendment_vote((select id from amendments where agenda_item_id=%L and no=2),''open'')', i2)),
    (471, 'amendment + tie: one for', 'ok', b, format('select cast_ballot((select v.id from votes v where v.session_id=%L and v.status=''open''),%L,''for'')', s2, m2)),
    (472, 'amendment + tie: one against', 'ok', d, format('select cast_ballot((select v.id from votes v where v.session_id=%L and v.status=''open''),%L,''against'')', s2, m3)),
    (473, 'amendment + tie: chair ends it', 'ok', a, format('select tally_vote((select v.id from votes v where v.session_id=%L and v.status=''open''))', s2)),
    (474, 'amendment + tie: announced', 'ok', c, format('select announce_vote_results((select v.id from votes v where v.session_id=%L and v.results_announced_at is null))', s2)),
    (475, 'amendment + tie: still open while level', 'ok', b, format('select 1 from amendments a join votes v on v.amendment_id=a.id where a.agenda_item_id=%L and a.no=2 and a.status=''proposed'' and v.result=''tie''', i2)),
    (476, 'amendment + tie: the chair decides', 'ok', a, format('select cast_deciding_vote((select v.id from votes v where v.session_id=%L and v.result=''tie''),''for'')', s2)),
    (477, 'amendment + tie: then the text changes', 'ok', b, format('select 1 from agenda_items where id=%L and description=''ONE 2''', i2)),
    (481, 'nudge: councillor', 'not_authorized', b, format('select claim_rsvp_nudge(%L)', nxt)),
    (482, 'nudge: outsider', 'not_authorized', z, format('select claim_rsvp_nudge(%L)', nxt)),
    (483, 'nudge: a sitting under way', 'wrong_step', a, format('select claim_rsvp_nudge(%L)', live)),
    (484, 'nudge: only who hasn''t answered', 'ok', a, format('select 1 from (select array_agg(sub_endpoint) e from claim_rsvp_nudge(%L)) q where ''https://probe/b''=any(e) and not e && array[''https://probe/c'',''https://probe/d'']', nxt)),
    (485, 'nudge: again at once', 'nudge_too_soon', a, format('select claim_rsvp_nudge(%L)', nxt)),
    (486, 'dates: councillor asks', 'row-level security', b, format('insert into polls(term_id,title,multi) values(%L,''when'',true)', t1)),
    (487, 'dates: chair asks', 'ok', a, format('insert into polls(term_id,title,multi) values(%L,''when'',true)', t1)),
    (488, 'dates: ... with a date', 'ok', a, 'insert into poll_options(poll_id,label,starts_at) select id,''d1'',now()+interval ''5 days'' from polls where title=''when'''),
    (489, 'dates: councillor can come', 'ok', b, format('select poll_answer((select id from polls where title=''when''),%L,array(select id from poll_options where label=''d1''))', mb)),
    (490, 'dates: councillor sees the date', 'ok', c, 'select 1 from poll_options where label=''d1'' and starts_at is not null'),
    (491, 'dates: outsider', 'rows=0', z, 'select 1 from poll_options where label=''d1'''),
    (492, 'dates: moved after an answer', 'poll_answered', a, 'update poll_options set starts_at=now() where label=''d1'''),
    (493, 'dates: councillor ties it to a sitting', 'rows=0', b, format('update polls set session_id=%L where title=''when''', nxt)),
    (494, 'dates: a sitting of another council', 'session_of_another_term', a, format('update polls set session_id=%L where title=''when''', (select x.id from sessions x where x.term_id <> t1 limit 1))),
    (495, 'dates: chair ties it to the new sitting', 'ok', a, format('update polls set session_id=%L, closed_at=now() where title=''when''', nxt)),
    (496, 'dates: too late to answer', 'row-level security', c, format('select poll_answer((select id from polls where title=''when''),%L,array(select id from poll_options where label=''d1''))', mc)),
    (497, 'plan: councillor plans', 'not_authorized', b, 'select create_circular_vote(''probe-prop'',''plan'','''',false,now()+interval ''9 hours'',now()+interval ''1 hour'')'),
    (498, 'plan: ends before it starts', 'deadline_too_soon', a, 'select create_circular_vote(''probe-prop'',''plan'','''',false,now()+interval ''1 hour'',now()+interval ''9 hours'')'),
    (499, 'plan: chair plans', 'ok', a, 'select create_circular_vote(''probe-prop'',''plan'','''',false,now()+interval ''9 hours'',now()+interval ''1 hour'',false)'),
    (500, 'plan: councillor sees it waiting', 'ok', b, 'select 1 from votes v join sessions s on s.id=v.session_id where s.title=''plan'' and v.status=''pending'' and v.opened_at is null and s.opened_at is null'),
    (501, 'plan: outsider', 'rows=0', z, 'select 1 from sessions where title=''plan'''),
    (502, 'plan: a ballot before the start', 'vote_not_open', b, 'select cast_ballot(v.id,m.id,''for'') from votes v join sessions s on s.id=v.session_id join mandates m on m.term_id=s.term_id and m.profile_id=auth.uid() where v.title=''Głosowanie: plan'''),
    (503, 'plan: chair opens it by hand', 'use_tally_vote_to_close', a, 'update votes set status=''open'' where title=''Głosowanie: plan'''),
    (504, 'plan: the other one opens when due', 'ok', b, 'select 1 where close_due_circular_votes() >= 1'),
    (505, 'plan: ... and only that one', 'ok', b, format('select 1 from votes v, votes w where v.id=%L and v.status=''open'' and v.opened_at is not null and w.title=''Głosowanie: plan'' and w.status=''pending''', cv)),
    (506, 'plan: vote 1', 'ok', b, format('select cast_ballot(%L,%L,''for'')', cv, mb)),
    (507, 'plan: vote 2', 'ok', c, format('select cast_ballot(%L,%L,''for'')', cv, mc)),
    (508, 'plan: chair ends it', 'ok', a, format('select tally_vote(%L)', cv)),
    (509, 'plan: adopted', 'ok', b, format('select 1 from votes where id=%L and result=''passed''', cv)),
    (510, 'plan: no resolution, as chosen', 'rows=0', a, format('select 1 from resolutions where session_id=%L', cs)),
    (511, 'plan: councillor calls it off', 'not_authorized', b, 'select cancel_planned_vote((select id from votes where title=''Głosowanie: plan''))'),
    (512, 'plan: outsider calls it off', 'not_authorized', z, 'select cancel_planned_vote((select id from votes where title=''Głosowanie: plan''))'),
    (513, 'plan: too late to call off', 'vote_not_planned', a, format('select cancel_planned_vote(%L)', cv)),
    (514, 'plan: chair calls it off', 'ok', a, 'select cancel_planned_vote((select id from votes where title=''Głosowanie: plan''))'),
    (515, 'plan: ... for good', 'ok', b, 'select 1 from votes v join sessions s on s.id=v.session_id where s.title=''plan'' and v.status=''cancelled'' and s.status=''cancelled'''),
    (516, 'plan: settings are private', 'permission denied', a, 'select 1 from app_settings'),
    (517, 'plan: the timer is not for clients', 'permission denied', a, 'select circular_tick()'),
    (518, 'plan: nor the list of notices', 'permission denied', a, 'select 1 from unannounced_circular_votes()'),
    (519, 'paper: councillor', 'not_authorized', b, format('select record_paper_vote(%s,''open'',''{"%s":"for"}'')', pa, mb)),
    (520, 'paper: outsider', 'not_authorized', z, format('select record_paper_vote(%s,''open'',''{"%s":"for"}'')', pa, mb)),
    (521, 'paper: nobody voted', 'bad_ballots', a, format('select record_paper_vote(%s,''open'',''{}'')', pa)),
    (522, 'paper: someone from another council', 'bad_ballots', a, format('select record_paper_vote(%s,''open'',''{"%s":"for"}'')', pa, m2)),
    (523, 'paper: a made-up choice', 'bad_ballots', a, format('select record_paper_vote(%s,''open'',''{"%s":"maybe"}'')', pa, mb)),
    (524, 'paper: an item without a vote', 'wrong_step', a, format('select record_paper_vote((select id from agenda_items where title=''Paper C''),''open'',''{"%s":"for"}'')', mb)),
    (525, 'paper: nothing left of the refused ones', 'rows=0', a, 'select 1 from votes v join sessions s on s.id=v.session_id where s.title=''paper'''),
    (526, 'paper: open vote', 'ok', a, format('select record_paper_vote(%s,''open'',''{"%s":"for","%s":"for"}'')', pa, mb, mc)),
    (527, 'paper: adopted, marked, counted', 'ok', b, 'select 1 from votes where title=''Głosowanie: Paper A'' and on_paper and status=''closed'' and result=''passed'' and votes_for=2 and secret_cast_count=2 and total_eligible=2'),
    (528, 'paper: named', 'rows=2', c, 'select 1 from ballots b join votes v on v.id=b.vote_id where v.title=''Głosowanie: Paper A'' and b.choice=''for'''),
    (529, 'paper: a resolution comes of it', 'ok', a, 'select 1 from resolutions r join votes v on v.id=r.vote_id where v.title=''Głosowanie: Paper A'''),
    (530, 'paper: twice', 'already_voted', a, format('select record_paper_vote(%s,''open'',''{"%s":"against"}'')', pa, mb)),
    (531, 'paper: secret, too many', 'more_ballots_than_present', a, format('select record_paper_vote(%s,''secret'',''{"for":2,"against":1}'')', pb)),
    (532, 'paper: secret, not a number', 'bad_ballots', a, format('select record_paper_vote(%s,''secret'',''{"for":"-1","against":2}'')', pb)),
    (533, 'paper: secret, with names', 'bad_ballots', a, format('select record_paper_vote(%s,''secret'',''{"%s":"for"}'')', pb, mb)),
    (534, 'paper: secret', 'ok', a, format('select record_paper_vote(%s,''secret'',''{"for":0,"against":2}'')', pb)),
    (535, 'paper: secret, counted without names', 'ok', b, 'select 1 from votes v where v.title=''Opinia: Paper B'' and v.vote_kind=''opinion'' and v.result=''rejected'' and v.votes_against=2 and not exists (select 1 from ballots b where b.vote_id=v.id)'),
    (536, 'paper: councillor marks an own vote as paper', 'rows=0', b, 'update votes set on_paper=false where title=''Głosowanie: Paper A''')
  ) q(n, step, expected, uid, q) loop
    insert into cases (n, step, expected, uid, q, aal) values (r.n, r.step, r.expected, r.uid, r.q, 'aal2');
  end loop;
end $$;

set local role authenticated;
do $$
declare c record; g text; k int;
begin
  for c in select * from cases where n >= 401 order by n loop
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated', 'aal', c.aal)::text, true);
    begin
      execute c.q;
      get diagnostics k = row_count;
      g := case when k = 1 then 'ok' else 'rows=' || k end;
    exception when others then g := sqlerrm;
    end;
    insert into probe_out values (c.n, c.step, c.expected, g, position(c.expected in g) > 0);
  end loop;
end $$;
reset role;

insert into probe_out
select 50, 'audit: exactly the two honest entries, no choice', 'ballot.cast {"vote_type": "open"}, vote.closed {}', g,
       g = 'ballot.cast {"vote_type": "open"}, vote.closed {}'
from (select coalesce(string_agg(a.action || ' ' || a.metadata, ', ' order by a.action), '-') g
      from audit_log a join votes v on v.id = a.target_id join sessions s on s.id = v.session_id
      where s.title = 'probe' and a.created_at = now() and a.action <> 'vote.announced') q; -- that one: cases 192, 195

insert into probe_out
select 95, 'audit: the deleted trial leaves one entry', '1', count(*)::text, count(*) = 1
from audit_log where action = 'session.trial_deleted' and metadata->>'item' = 'Próba: rehearsal' and created_at = now();

insert into probe_out
select 115, 'task: a new deadline allows new reminders', '0', count(*)::text, count(*) = 0
from push_events e join tasks t on t.id = e.target_id where t.title = 'probe';

insert into probe_out
select 145, 'backup code: its use is in the log once', '1', count(*)::text, count(*) = 1
from audit_log where action = 'member.mfa_backup_used' and created_at = now();

insert into probe_out
select 280, 'change: one entry a time, with the old date', '1 1 1 1', g, g = '1 1 1 1'
from (select concat_ws(' ', count(*) filter (where action = 'session.changed' and metadata->'fields' = '["miejsce", "tryb"]'),
        count(*) filter (where action = 'session.changed' and metadata->>'fields' like '%termin (był %'),
        count(*) filter (where action = 'session.cancelled' and metadata->>'note' = 'probe why'),
        count(*) filter (where action = 'session.restored')) g
      from audit_log where metadata->>'item' = 'probe moved' and created_at = now()) q;

select * from probe_out order by n;
rollback;
