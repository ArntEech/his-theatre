-- His Theatre: attendance by main drive, and extra powers for named members.
--   * Everyone meets together on rehearsal days, then splits into drives. Each member has one
--     mark per rehearsal, and it belongs to their MAIN drive (members.drive). The drives listed
--     as interests still decide which drive posts a member sees on News, not attendance.
--   * A drive head sees and marks only the members whose main drive they lead. A drive with
--     two heads: both see the same list.
--   * Member powers, given by officers:
--       attendance  marks attendance for every member (cover when a drive head is away), with
--                   the officers' grace period. Nothing else.
--       news        posts to everyone and pins on News, sees views and reports, removes
--                   comments. No money or member records.
--     Officers (Director, Financial Secretary, Treasurer) have both by office.
-- Run once, after 0012_lock_net.sql.

-- ---------------------------------------------------------------------------
-- 1. Member powers
-- ---------------------------------------------------------------------------
create table if not exists public.member_powers (
  member_id  uuid not null references public.members (id) on delete cascade,
  power      text not null check (power in ('attendance', 'news')),
  given_by   uuid references public.members (id),
  given_at   timestamptz not null default now(),
  primary key (member_id, power)
);
create index if not exists member_powers_given_by on public.member_powers (given_by);

alter table public.member_powers enable row level security;
drop policy if exists member_powers_read on public.member_powers;
create policy member_powers_read on public.member_powers for select to authenticated
  using (public.current_member_id() is not null);
revoke all on public.member_powers from anon, public;
grant select on public.member_powers to authenticated;
grant all on public.member_powers to service_role;

create or replace function private.has_power(p_power text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.member_powers p join public.members m on m.id = p.member_id
    where m.auth_user_id = (select auth.uid()) and m.is_active and p.power = p_power)
$$;

-- The powers the signed-in person holds, by office or given.
create or replace function public.my_powers()
returns text[] language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when public.is_admin() or private.has_power('attendance') then 'attendance' end,
    case when public.is_admin() or private.has_power('news') then 'news' end], null)
$$;

create or replace function public.covers_attendance()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or private.has_power('attendance')
$$;

create or replace function public.news_officer()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or private.has_power('news')
$$;

-- Everyone given a power (shown on the member page and the attendance screens).
create or replace function public.list_member_powers()
returns table (member_id uuid, full_name text, power text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.full_name, p.power
  from public.member_powers p join public.members m on m.id = p.member_id
  where m.is_active and public.current_member_id() is not null
  order by p.power, m.full_name
$$;

create or replace function public.set_member_power(p_member uuid, p_power text, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare who public.members;
begin
  if not public.is_admin() then raise exception 'Only officers can give powers.'; end if;
  if p_power not in ('attendance', 'news') then raise exception 'Unknown power.'; end if;
  select * into who from public.members where id = p_member and is_active;
  if not found then raise exception 'Member not found.'; end if;
  if p_on then
    insert into public.member_powers (member_id, power, given_by) values (p_member, p_power, public.current_member_id())
    on conflict do nothing;
  else
    delete from public.member_powers where member_id = p_member and power = p_power;
  end if;
  if found then
    perform private.log_action('member_powers', p_member::text,
      format('%s %s %s', case when p_on then 'gave' else 'took away from' end, who.full_name,
             case p_power when 'attendance' then 'attendance for everyone' else 'News officer' end));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Attendance by main drive
-- ---------------------------------------------------------------------------
create or replace function public.can_take_attendance()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.covers_attendance() or cardinality(public.my_led_drives()) > 0
$$;

-- May the signed-in person mark this member: cover for everyone, or head of their main drive.
create or replace function public.may_mark(p_member uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.covers_attendance()
    or exists (select 1 from public.members m
               where m.id = p_member and trim(m.drive) <> '' and trim(m.drive) = any (public.my_led_drives()))
$$;

-- On the roll: dues started by that week, not left, and for a drive's own rehearsal, in that drive.
create or replace function private.on_roll(p_member uuid, r public.rehearsals)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.member_semesters ms
    join public.members m on m.id = ms.member_id
    left join public.semester_weeks w on w.semester_id = ms.semester_id and w.week_no = ms.start_week_no
    where ms.member_id = p_member and ms.semester_id = r.semester_id
      and m.is_active and (m.left_on is null or m.left_on >= r.held_on)
      and (w.week_start is null or r.held_on >= w.week_start)
      and (r.drive is null or trim(m.drive) = r.drive))
$$;

create or replace function private.mark_deadline(r public.rehearsals)
returns date language plpgsql stable security definer set search_path = '' as $$
declare
  head_days int := coalesce((select value::int from private.settings where key = 'attendance_head_days'), 3);
  officer_days int := coalesce((select value::int from private.settings where key = 'attendance_officer_days'), 7);
  before date := (select value::date from private.settings where key = 'attendance_catchup_before');
  until date := (select value::date from private.settings where key = 'attendance_catchup_until');
  d date;
begin
  if public.is_super_admin() then return null; end if;
  d := r.held_on + case when public.covers_attendance() then officer_days else head_days end;
  if before is not null and r.held_on < before then d := greatest(d, until); end if;
  return d;
end $$;

create or replace function private.mark_problem(r public.rehearsals)
returns text language plpgsql stable security definer set search_path = '' as $$
declare d date;
begin
  if (select is_closed from public.semesters where id = r.semester_id) then return 'This semester is closed.'; end if;
  if r.is_cancelled then return 'This rehearsal was cancelled.'; end if;
  if r.held_on > private.today() then return 'You can take attendance on the day of the rehearsal.'; end if;
  if not public.can_take_attendance() then return 'Only drive heads and the people covering for them take attendance.'; end if;
  d := private.mark_deadline(r);
  if d is not null and private.today() > d then
    return format('Attendance for %s closed on %s. Ask %s to change it.', private.day_label(r.held_on), private.day_label(d),
                  case when public.covers_attendance() then 'the Director' else 'an officer' end);
  end if;
  return null;
end $$;

-- Marks for members outside the marker's reach are skipped and counted, never saved.
create or replace function public.mark_attendance(p_rehearsal uuid, p_marks jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.rehearsals; problem text; m jsonb; mid uuid; st text; changed int := 0; skipped int := 0;
  me uuid := public.current_member_id(); totals jsonb;
begin
  select * into r from public.rehearsals where id = p_rehearsal;
  if not found then raise exception 'Rehearsal not found.'; end if;
  problem := private.mark_problem(r);
  if problem is not null then raise exception '%', problem; end if;
  if jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 500 then raise exception 'Nothing to save.'; end if;

  for m in select * from jsonb_array_elements(p_marks) loop
    mid := (m ->> 'member_id')::uuid;
    st := m ->> 'status';
    if not public.may_mark(mid) then skipped := skipped + 1; continue; end if;
    if not private.on_roll(mid, r) and not exists (select 1 from public.attendance where rehearsal_id = r.id and member_id = mid) then
      continue;
    end if;
    if st is null then
      delete from public.attendance where rehearsal_id = r.id and member_id = mid;
      if found then changed := changed + 1; end if;
    elsif st in ('present', 'absent', 'excused') then
      insert into public.attendance (rehearsal_id, member_id, status, marked_by)
      values (r.id, mid, st::public.attendance_status, me)
      on conflict (rehearsal_id, member_id) do update
        set status = excluded.status, marked_by = excluded.marked_by, marked_at = now()
        where public.attendance.status is distinct from excluded.status;
      if found then changed := changed + 1; end if;
    else
      raise exception 'Unknown attendance mark.';
    end if;
  end loop;

  select jsonb_build_object(
    'present', count(*) filter (where status = 'present'),
    'absent', count(*) filter (where status = 'absent'),
    'excused', count(*) filter (where status = 'excused'))
  into totals from public.attendance where rehearsal_id = r.id;
  update public.rehearsals set roll_taken = exists (select 1 from public.attendance where rehearsal_id = r.id)
  where id = r.id;

  if changed > 0 then
    perform private.log_action('attendance', r.id::text,
      format('took attendance for %s%s: %s present, %s absent, %s absent with excuse',
             private.day_label(r.held_on), coalesce(' (' || r.drive || ')', ''),
             totals ->> 'present', totals ->> 'absent', totals ->> 'excused'));
  end if;
  return totals || jsonb_build_object('changed', changed, 'skipped', skipped);
end $$;

-- The roll: a drive head gets the members of the drives they lead; cover gets everyone.
-- "drives" holds the member's main drive only.
create or replace function public.roll_call(p_rehearsal uuid)
returns table (member_id uuid, member_code text, full_name text, drives text[], status public.attendance_status,
               marked_by_name text, marked_at timestamptz, excuse_reason text, excuse_status text)
language plpgsql stable security definer set search_path = '' as $$
declare r public.rehearsals; everyone boolean := public.covers_attendance(); led text[] := public.my_led_drives();
begin
  if not public.can_take_attendance() then raise exception 'Only drive heads and the people covering for them take attendance.'; end if;
  select * into r from public.rehearsals where id = p_rehearsal;
  if not found then raise exception 'Rehearsal not found.'; end if;
  return query
    select m.id, m.member_code, m.full_name,
           case when trim(m.drive) = '' then '{}'::text[] else array[trim(m.drive)] end,
           a.status, mb.full_name, a.marked_at, e.reason, e.status
    from public.members m
    join public.member_semesters ms on ms.member_id = m.id and ms.semester_id = r.semester_id
    left join public.attendance a on a.rehearsal_id = r.id and a.member_id = m.id
    left join public.members mb on mb.id = a.marked_by
    left join public.excuse_requests e on e.rehearsal_id = r.id and e.member_id = m.id
    where (private.on_roll(m.id, r) or a.status is not null)
      and (everyone or trim(m.drive) = any (led))
    order by m.full_name;
end $$;

create or replace function public.decide_excuse(p_rehearsal uuid, p_member uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rehearsals; who text;
begin
  if not public.can_take_attendance() then raise exception 'Only drive heads and officers can answer excuses.'; end if;
  if not public.may_mark(p_member) then raise exception 'That member''s drive head answers their excuse.'; end if;
  select * into r from public.rehearsals where id = p_rehearsal;
  if not found then raise exception 'Rehearsal not found.'; end if;
  if (select is_closed from public.semesters where id = r.semester_id) then raise exception 'This semester is closed.'; end if;
  update public.excuse_requests set status = case when p_approve then 'approved' else 'declined' end,
    decided_by = public.current_member_id(), decided_at = now()
  where rehearsal_id = p_rehearsal and member_id = p_member;
  if not found then raise exception 'Request not found.'; end if;
  if p_approve then
    insert into public.attendance (rehearsal_id, member_id, status, marked_by)
    values (p_rehearsal, p_member, 'excused', public.current_member_id())
    on conflict (rehearsal_id, member_id) do update set status = 'excused', marked_by = excluded.marked_by, marked_at = now();
  end if;
  select full_name into who from public.members where id = p_member;
  perform private.log_action('attendance', p_rehearsal::text,
    format('%s %s''s excuse for %s', case when p_approve then 'approved' else 'declined' end, who, private.day_label(r.held_on)));
end $$;

-- Marks and excuses: your own, or the members you may mark.
drop policy if exists attendance_read on public.attendance;
create policy attendance_read on public.attendance for select to authenticated
  using (member_id = public.current_member_id() or public.may_mark(member_id));
drop policy if exists excuses_read on public.excuse_requests;
create policy excuses_read on public.excuse_requests for select to authenticated
  using (member_id = public.current_member_id() or public.may_mark(member_id));

-- Evening reminder: each drive head whose drive (by main drive) has nobody marked yet.
create or replace function private.attendance_reminders()
returns void language plpgsql security definer set search_path = '' as $$
declare
  r public.rehearsals; h record; t date := private.today();
  head_days int := coalesce((select value::int from private.settings where key = 'attendance_head_days'), 3);
begin
  for r in select * from public.rehearsals where held_on = t and not is_cancelled loop
    if (select is_closed from public.semesters where id = r.semester_id) then continue; end if;
    for h in
      select dh.member_id, dh.drive from public.drive_heads dh join public.members m on m.id = dh.member_id
      where m.is_active and (r.drive is null or r.drive = dh.drive)
        and not exists (select 1 from public.attendance a join public.members x on x.id = a.member_id
                        where a.rehearsal_id = r.id and trim(x.drive) = dh.drive)
    loop
      perform private.notify(array[h.member_id], 'attendance', 'Attendance not taken',
        format('You haven''t taken attendance for %s (%s). You have until %s.', private.day_label(t), h.drive,
               private.day_label(t + head_days)),
        '/attendance/take');
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. News officers
-- ---------------------------------------------------------------------------
create or replace function public.can_see_post(p_drive text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.current_member_id() is not null and (
    p_drive is null or public.news_officer()
    or p_drive = any (private.member_drives(public.current_member_id()))
    or p_drive = any (public.my_led_drives()))
$$;

create or replace function public.my_post_labels()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct l), '{}') from (
    select m.position as l from public.members m where m.id = public.current_member_id() and public.is_admin()
    union all
    select nullif(trim(m.portfolio), '') from public.members m
      where m.id = public.current_member_id() and (public.news_officer() or cardinality(public.my_led_drives()) > 0)
    union all
    select 'Officer' where public.news_officer()
    union all
    select 'Head, ' || d from unnest(public.my_led_drives()) d
  ) s where l is not null
$$;

create or replace function private.prepare_post()
returns trigger language plpgsql security definer set search_path = '' as $$
declare labels text[];
begin
  if tg_op = 'INSERT' then
    if private.from_app() and not private.trusted() then
      if not (public.news_officer() or cardinality(public.my_led_drives()) > 0) then
        raise exception 'Only officers and drive heads can post.';
      end if;
      new.author_id := public.current_member_id();
      new.kind := 'post';
      new.created_at := now();
      new.edited_at := null;
      new.pinned_at := null;
      new.pinned_by := null;
      new.birthday_on := null;
      new.birthday_members := null;
      new.drive := nullif(trim(coalesce(new.drive, '')), '');
      if not public.news_officer() and (new.drive is null or not (new.drive = any (public.my_led_drives()))) then
        raise exception 'Drive heads post to their own drive.';
      end if;
      labels := public.my_post_labels();
      if new.author_label = '' or not (new.author_label = any (labels)) then new.author_label := labels[1]; end if;
    end if;
    new.tags := private.clean_tags(new.tags);
    return new;
  end if;

  if private.from_app() and not private.trusted() then
    if old.author_id is distinct from public.current_member_id() then raise exception 'Only the person who posted can edit it.'; end if;
    if new.author_id is distinct from old.author_id or new.kind is distinct from old.kind or new.drive is distinct from old.drive
       or new.created_at is distinct from old.created_at or new.pinned_at is distinct from old.pinned_at
       or new.pinned_by is distinct from old.pinned_by or new.birthday_on is distinct from old.birthday_on
       or new.birthday_members is distinct from old.birthday_members or new.author_label is distinct from old.author_label then
      raise exception 'That part of a post can''t be changed.';
    end if;
  end if;
  new.tags := private.clean_tags(new.tags);
  if new.body is distinct from old.body or new.tags is distinct from old.tags or new.event_at is distinct from old.event_at then
    new.edited_at := now();
  end if;
  return new;
end $$;

drop policy if exists posts_insert on public.posts;
create policy posts_insert on public.posts for insert to authenticated
  with check (public.news_officer() or cardinality(public.my_led_drives()) > 0);
drop policy if exists comments_remove on public.post_comments;
create policy comments_remove on public.post_comments for delete to authenticated
  using (member_id = public.current_member_id() or public.news_officer()
         or exists (select 1 from public.posts p where p.id = post_id and p.author_id = public.current_member_id()));

create or replace function public.pin_post(p_id uuid, p_pin boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.news_officer() then raise exception 'Only officers can pin posts.'; end if;
  if p_pin and (select count(*) from public.posts where pinned_at is not null and id <> p_id) >= 3 then
    raise exception 'Up to 3 posts can be pinned. Unpin one first.';
  end if;
  perform set_config('his.trusted', 'on', true);
  update public.posts set pinned_at = case when p_pin then now() end, pinned_by = case when p_pin then public.current_member_id() end
  where id = p_id;
  perform set_config('his.trusted', 'off', true);
  if not found then raise exception 'Post not found.'; end if;
end $$;

-- Who hears about a post: as before, plus News officers for drive posts.
create or replace function private.post_audience(p_drive text, p_except uuid)
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.id), '{}') from public.members m
  where m.is_active and m.is_activated and m.id is distinct from p_except
    and (p_drive is null or m.role in ('admin', 'super_admin')
         or p_drive = any (private.member_drives(m.id))
         or exists (select 1 from public.drive_heads h where h.member_id = m.id and h.drive = p_drive)
         or exists (select 1 from public.member_powers p where p.member_id = m.id and p.power = 'news'))
$$;

-- post_viewers and reported_comments: officers and News officers.
do $$
declare f text;
begin
  foreach f in array array['post_viewers', 'reported_comments'] loop
    execute (
      select replace(pg_get_functiondef(p.oid), 'if not public.is_admin() then', 'if not public.news_officer() then')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Grants
-- ---------------------------------------------------------------------------
revoke all on function private.has_power(text) from public, anon, authenticated;
revoke all on function public.my_powers(), public.covers_attendance(), public.news_officer(),
  public.list_member_powers(), public.set_member_power(uuid, text, boolean), public.may_mark(uuid) from public, anon;
grant execute on function public.my_powers(), public.covers_attendance(), public.news_officer(),
  public.list_member_powers(), public.set_member_power(uuid, text, boolean), public.may_mark(uuid) to authenticated;
