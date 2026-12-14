-- His Theatre: a level for postgraduate students.
--   * members.level holds 100 to 900 for undergraduate levels, or 1000 for postgraduate.
--     The app shows 1000 as "Postgraduate".
-- Run once, after 0014_own_profile.sql.

alter table public.members drop constraint if exists members_level_check;
alter table public.members add constraint members_level_check
  check (level = 1000 or (level between 100 and 900 and level % 100 = 0));

do $$
declare def text;
begin
  select pg_get_functiondef('public.update_my_profile(jsonb)'::regprocedure) into def;
  def := replace(def,
    'if lvl is not null and (lvl < 100 or lvl > 900 or lvl % 100 <> 0) then raise exception ''Level should be like 100, 200, 300 or 400.''; end if;',
    'if lvl is not null and lvl <> 1000 and (lvl < 100 or lvl > 900 or lvl % 100 <> 0) then raise exception ''Level should be like 100, 200, 300 or 400, or Postgraduate.''; end if;');
  if position('lvl <> 1000' in def) = 0 then raise exception 'update_my_profile did not change'; end if;
  execute def;
end $$;
