-- His Theatre: members edit their own details (Settings → Account).
--   * Editable by the member: main drive, other drives of interest, phone, birthday, level,
--     course, hall, experience. Name, Member ID, dues category, portfolio and role stay with
--     the officers.
--   * A change of main drive moves the member to that drive's roll call at once (the roll is
--     built from members.drive each time it loads). It is written to the activity log, and the
--     heads of the old and new drives get a notification. Marks already given are unchanged.
--   * "No rehearsal" for a day that has passed (e.g. the venue was taken): officers and members
--     with Attendance for Everyone can cancel a past rehearsal while the semester is open. It
--     stops counting for everyone; marks already taken are kept but don't count, and come back
--     if it is restored. No notice is posted for a past day.
-- Run once, after 0013_main_drive_attendance.sql.

-- The drives a member can choose: the five drives, any drive with a head, and any main drive
-- already in use.
create or replace function public.known_drives()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(d order by d), '{}') from (
    select unnest(array['Anointed Reflections', 'Divine Pulse', 'His Redeemed Acts', 'Tribe of Judah', 'Unashamed Voices']) as d
    union
    select drive from public.drive_heads
    union
    select trim(drive) from public.members where is_active and trim(drive) <> ''
  ) s
$$;

create or replace function public.update_my_profile(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me public.members;
  drives text[] := public.known_drives();
  new_drive text; interests text; v_phone text; bday int; bmonth int; lvl int;
  v_course text; v_hall text; exp text; exp_notes text;
  part text; cleaned text[] := '{}';
begin
  select * into me from public.members where auth_user_id = (select auth.uid()) and is_active;
  if not found then raise exception 'Sign in first.'; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'Nothing to save.'; end if;

  -- Main drive
  new_drive := trim(coalesce(p ->> 'drive', me.drive));
  if new_drive = '' or not (new_drive = any (drives)) then raise exception 'Choose your main drive from the list.'; end if;

  -- Other drives: known drives only, no repeats, never the main drive.
  foreach part in array string_to_array(coalesce(p ->> 'drive_interests', me.drive_interests), ',') loop
    part := trim(part);
    if part = '' or part = new_drive or part = any (cleaned) then continue; end if;
    if not (part = any (drives)) then raise exception 'Choose other drives from the list.'; end if;
    cleaned := cleaned || part;
  end loop;
  interests := array_to_string(cleaned, ', ');

  v_phone := trim(coalesce(p ->> 'phone', me.phone));
  if v_phone <> '' and v_phone !~ '^\+?[0-9 ]{9,16}$' then raise exception 'Write the phone number like 0241234567.'; end if;

  bday := case when p ? 'birth_day' then (p ->> 'birth_day')::int else me.birth_day end;
  bmonth := case when p ? 'birth_month' then (p ->> 'birth_month')::int else me.birth_month end;
  if (bday is null) <> (bmonth is null) then raise exception 'Give both the day and month of your birthday.'; end if;
  if bmonth is not null and (bmonth not between 1 and 12 or bday < 1
     or bday > (array[31,29,31,30,31,30,31,31,30,31,30,31])[bmonth]) then
    raise exception 'That birthday isn''t a real date.';
  end if;

  lvl := case when p ? 'level' then (p ->> 'level')::int else me.level end;
  if lvl is not null and (lvl < 100 or lvl > 900 or lvl % 100 <> 0) then raise exception 'Level should be like 100, 200, 300 or 400.'; end if;

  v_course := trim(coalesce(p ->> 'course', me.course));
  v_hall := trim(coalesce(p ->> 'hall', me.hall));
  exp := trim(coalesce(p ->> 'experience', me.experience));
  exp_notes := trim(coalesce(p ->> 'experience_notes', me.experience_notes));
  if length(v_course) > 120 or length(v_hall) > 120 or length(exp) > 60 or length(exp_notes) > 500 then
    raise exception 'One of the answers is too long.';
  end if;

  update public.members set
    drive = new_drive, drive_interests = interests, phone = v_phone,
    birth_day = bday, birth_month = bmonth, level = lvl,
    course = v_course, hall = v_hall,
    experience = exp, experience_notes = exp_notes, updated_at = now()
  where id = me.id;

  if trim(me.drive) is distinct from new_drive then
    perform private.log_action('members', me.id::text,
      format('%s changed their main drive from %s to %s', me.full_name, coalesce(nullif(trim(me.drive), ''), 'none'), new_drive));
    perform private.notify(
      array(select h.member_id from public.drive_heads h
            where h.drive in (trim(me.drive), new_drive) and h.member_id <> me.id),
      'attendance', 'Drive change',
      format('%s moved to %s%s. Your roll call is updated.', me.full_name, new_drive,
             coalesce(' (from ' || nullif(trim(me.drive), '') || ')', '')),
      '/attendance/take');
  end if;
end $$;

revoke all on function public.known_drives(), public.update_my_profile(jsonb) from public, anon;
grant execute on function public.known_drives(), public.update_my_profile(jsonb) to authenticated;

-- Cancel or restore a rehearsal. Officers and cover: any rehearsal, past days included.
-- Drive heads: their own drive's extra rehearsals, from today on.
create or replace function public.cancel_rehearsal(p_id uuid, p_reason text, p_cancel boolean default true)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rehearsals; reason text := nullif(left(trim(coalesce(p_reason, '')), 200), '');
begin
  select * into r from public.rehearsals where id = p_id;
  if not found then raise exception 'Rehearsal not found.'; end if;
  if not public.covers_attendance() then
    if r.kind = 'regular' then raise exception 'Only officers can cancel a regular rehearsal.'; end if;
    perform private.require_rehearsal_power(r.drive);
    if p_cancel and r.held_on < private.today() then
      raise exception 'That rehearsal has already happened. Ask an officer to mark it as no rehearsal.';
    end if;
  end if;
  if (select is_closed from public.semesters where id = r.semester_id) then raise exception 'This semester is closed.'; end if;
  update public.rehearsals set is_cancelled = p_cancel, cancel_reason = case when p_cancel then reason end where id = p_id;
  perform private.log_action('rehearsals', p_id::text,
    format('%s the rehearsal on %s%s', case when p_cancel then 'cancelled' else 'restored' end,
           private.day_label(r.held_on), coalesce(': ' || reason, '')));
end $$;
