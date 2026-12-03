-- His Theatre: small fixes after the first week live.
--   * The catch-up for rehearsals before the app was in use also covers Thu 26 Nov (launch day),
--     so drive heads can fill it in until 6 Dec like the earlier ones.
--   * Members' own-row check runs once per query instead of once per row.
--   * Indexes for lookups by member and semester on the busier tables.
-- Run once, after 0010_present_absent.sql.

update private.settings set value = '2026-11-27' where key = 'attendance_catchup_before' and value = '2026-11-26';

drop policy if exists members_read on public.members;
create policy members_read on public.members for select to authenticated
  using (auth_user_id = (select auth.uid()) or (select public.is_admin()));

create index if not exists post_comments_member on public.post_comments (member_id);
create index if not exists post_likes_member on public.post_likes (member_id);
create index if not exists post_views_member on public.post_views (member_id);
create index if not exists excuse_requests_member on public.excuse_requests (member_id);
create index if not exists payments_semester on public.payments (semester_id);
create index if not exists adjustments_semester on public.adjustments (semester_id);
create index if not exists handovers_from on public.handovers (from_member_id);
create index if not exists handovers_to on public.handovers (to_member_id);
create index if not exists posts_author on public.posts (author_id);
