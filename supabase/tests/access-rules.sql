-- Access rules checked on the real database inside a transaction that is rolled
-- back (docs/db-access-rules.md). Run: npm run db:test
begin;
create temp table probe_out(n int, step text, expected text, got text, ok bool) on commit drop;
create temp table cases(n int, step text, expected text, uid uuid, q text) on commit drop;
grant all on probe_out, cases to authenticated;

do $$
declare
  v_term uuid; v_organ uuid; v_org uuid; v_old uuid; p uuid[]; m uuid[]; oldm uuid;
  s uuid[] := '{}'; v uuid[] := '{}'; x uuid; y uuid; cand uuid; pend uuid; appr uuid; f1 uuid; f2 uuid; i int;
begin
  select t.id, t.organ_id, o.org_id into v_term, v_organ, v_org
  from terms t join organs o on o.id = t.organ_id where t.is_active limit 1;
  -- Superadmins may do everything, so they prove nothing.
  select array_agg(profile_id), array_agg(id) into p, m from (
    select mm.profile_id, mm.id from mandates mm
    where mm.term_id = v_term and mm.is_active and mm.role = 'member'
      and not exists (select 1 from platform_admins a where a.profile_id = mm.profile_id)
    order by mm.id limit 6) q;
  if coalesce(array_length(p, 1), 0) < 6 then raise exception 'test needs 6 active members'; end if;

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

  insert into cases values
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
end $$;

set local role authenticated;
do $$
declare c record; g text; k int;
begin
  for c in select * from cases order by n loop
    perform set_config('request.jwt.claims', json_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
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
      where s.title = 'probe' and a.created_at = now()) q;

select * from probe_out order by n;
rollback;
