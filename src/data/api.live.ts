import type { AttendanceExportRow } from "./types";
import { isValidLevel } from "@/lib/profile";
// LIVE IMPLEMENTATION: the real His Theatre data, in Supabase.
//
// Same functions and shapes as api.mock.ts, so screens can't tell which one they use.
// Security does NOT live here. The database's own rules decide who may read or change what
// (supabase/migrations/): officer powers need a 6-digit officer PIN,
// money rows can't be edited or deleted, handovers go only from the Financial Secretary to
// the Treasurer, and so on. This file asks, then turns answers into the app's shapes and
// friendly words. Money is always integer pesewas.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { localToday } from "@/lib/dates";
import { normalizeMemberCode } from "@/lib/member-code";
import { isWeakPin, WEAK_PIN_MESSAGE } from "@/lib/pin";
import {
  byNewest,
  cashPosition,
  currentSemesterRecord,
  dashboard,
  duesFor,
  expenseRow,
  handoverRow,
  incomeRow,
  listItem,
  paymentRow,
  report,
  semesterDetail,
  todayReport,
  weeksOf,
  adjustmentRow,
  type Snapshot,
  memberName,
} from "./derive";
import {
  ApiError,
  type Adjustment,
  type AdjustmentInput,
  type AdjustmentRow,
  type AuditEntry,
  type AuditFilters,
  type CashPosition,
  type Dashboard,
  type DuesRate,
  type Expense,
  type ExpenseInput,
  type ExpenseRow,
  type Handover,
  type HandoverInput,
  type HandoverRow,
  type IncomeInput,
  type IncomeRow,
  type IsoDate,
  type Member,
  type MemberDetail,
  type MemberFilters,
  type MemberListItem,
  type MemberProfile,
  type MemberSemester,
  type MemberUpdate,
  type MyProfileUpdate,
  type MyDues,
  type NewMemberInput,
  type OtherIncome,
  type Payment,
  type PaymentRow,
  type Position,
  type RatesInput,
  type RecordPaymentInput,
  type Report,
  type Role,
  type Semester,
  type SemesterDetail,
  type SemesterInput,
  type SemesterWeek,
  type Session,
  type SetupCodeListItem,
  type SetupCodeResult,
  type TodayReport,
} from "./types";
import {
  DEFAULT_ATTENDANCE_RULES,
  NOTIFY_DEFAULTS,
  type AttendanceAccess,
  type AttendanceMarkInput,
  type AttendanceOverviewRow,
  type AttendanceTotals,
  type DriveHead,
  type MemberPower,
  type MemberPowerGrant,
  type MyAttendance,
  type MySettings,
  type NewRehearsalInput,
  type NewsAccess,
  type PendingExcuse,
  type PersonRef,
  type Post,
  type PostComment,
  type PostInput,
  type PostUpdate,
  type PushSubscriptionInput,
  type Rehearsal,
  type ReportedComment,
  type RollCallEntry,
} from "./community";
import { attendanceDrives, buildDays, drivesOf, missedInARow, nextRehearsal, summarize, type MemberWindow } from "@/lib/attendance";
import { DRIVES } from "@/lib/drives";

/* ------------------------------------------------------------------ */
/* Connection                                                           */
/* ------------------------------------------------------------------ */

let client: SupabaseClient | null = null;

/** The Supabase connection. Uses only the public (publishable) key, never a secret key. */
function sb(): SupabaseClient {
  if (!client) {
    const url = import.meta.env.VITE_SUPABASE_URL;
    const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) throw new ApiError("The app isn't connected to its database yet.");
    client = createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "his-theatre-auth",
      },
    });
  }
  return client;
}

type DbError = { message: string; code?: string } | null;

/** Database answers → words for people, with a code the screens can act on. */
function toApiError(error: DbError): ApiError {
  const message = error?.message ?? "";
  if (/Failed to fetch|NetworkError|network|fetch failed|Load failed/i.test(message))
    return new ApiError("No connection. Check your internet and try again.", "offline");
  if (/JWT|not authenticated|Auth session missing|refresh token/i.test(message))
    return new ApiError("Please sign in again.", "unauthenticated");
  if (/row-level security|permission denied/i.test(message))
    return new ApiError(
      "You don't have permission to do that. Officers: make sure you've set your 6-digit officer PIN (Settings).",
      "forbidden",
    );
  if (/Only the Director|Only officers/i.test(message)) return new ApiError(message, "forbidden");
  if (/semester is closed/i.test(message))
    return new ApiError(
      "This semester is closed. Money can no longer be recorded against it.",
      "closed",
    );
  if (error?.code === "23505" || /duplicate key/i.test(message))
    return new ApiError("That's already been recorded.", "duplicate");
  if (/violates check constraint|invalid input|value too long/i.test(message))
    return new ApiError("Some details aren't valid. Check the form and try again.", "invalid");
  if (/PGRST116|0 rows|multiple \(or no\) rows/i.test(message))
    return new ApiError("That record wasn't found, or you can't change it.", "not_found");
  // Messages written in the database's own rules are already plain English.
  return new ApiError(message || "Something went wrong. Please try again.");
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

async function run<T = any>(query: PromiseLike<{ data: unknown; error: DbError }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw toApiError(error);
  return data as T;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const PAGE = 1000;

/** Reads every row the person may see, a page at a time (the server sends at most 1000). */
async function all(table: string, orderBy: string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = sb().from(table).select("*");
    for (const col of orderBy) q = q.order(col);
    const rows = await run<Row[]>(q.range(from, from + PAGE - 1));
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/* ------------------------------------------------------------------ */
/* Rows → app shapes                                                    */
/* ------------------------------------------------------------------ */

const toMember = (r: Row): Member => ({
  id: r.id,
  memberCode: r.member_code,
  fullName: r.full_name,
  phone: r.phone ?? "",
  drive: r.drive ?? "",
  category: r.category ?? "member",
  role: r.role,
  position: (r.position ?? null) as Position,
  isActive: r.is_active ?? true,
  leftOn: r.left_on ?? null,
  isActivated: r.is_activated ?? true,
  isLocked: r.is_locked ?? false,
  portfolio: r.portfolio ?? "",
  profile: {
    birthDay: r.birth_day ?? null,
    birthMonth: r.birth_month ?? null,
    level: r.level ?? null,
    joinedAs: r.joined_as ?? null,
    course: r.course ?? "",
    hall: r.hall ?? "",
    driveInterests: r.drive_interests ?? "",
    experience: r.experience ?? "",
    experienceNotes: r.experience_notes ?? "",
  },
});

/** Profile changes → database columns, with lengths checked first. */
function profileColumns(p: Partial<MemberProfile>): Row {
  const out: Row = {};
  const text = (v: string, label: string, max: number) => {
    const t = v.trim();
    if (t.length > max) throw new ApiError(`${label} is too long (${max} letters at most).`, "invalid");
    return t;
  };
  if (p.birthDay !== undefined || p.birthMonth !== undefined) {
    const day = p.birthDay ?? null;
    const month = p.birthMonth ?? null;
    if ((day === null) !== (month === null)) throw new ApiError("Give both the day and month of the birthday.", "invalid");
    out.birth_day = day;
    out.birth_month = month;
  }
  if (p.level !== undefined) {
    if (p.level !== null && !isValidLevel(p.level))
      throw new ApiError("Level should be like 100, 200, 300 or 400, or Postgraduate.", "invalid");
    out.level = p.level;
  }
  if (p.joinedAs !== undefined) out.joined_as = p.joinedAs;
  if (p.course !== undefined) out.course = text(p.course, "Course", 120);
  if (p.hall !== undefined) out.hall = text(p.hall, "Hall of residence", 120);
  if (p.driveInterests !== undefined) out.drive_interests = text(p.driveInterests, "Drive interests", 200);
  if (p.experience !== undefined) out.experience = text(p.experience, "Experience", 60);
  if (p.experienceNotes !== undefined) out.experience_notes = text(p.experienceNotes, "Experience details", 500);
  return out;
}
const toSemester = (r: Row): Semester => ({
  id: r.id,
  name: r.name,
  startsOn: r.starts_on,
  endsOn: r.ends_on,
  isClosed: r.is_closed,
});
const toWeek = (r: Row): SemesterWeek => ({
  id: r.id,
  semesterId: r.semester_id,
  weekNo: r.week_no,
  weekStart: r.week_start,
  counts: r.counts,
  ...(r.label ? { label: r.label as string } : {}),
});
const toRate = (r: Row): DuesRate => ({
  semesterId: r.semester_id,
  category: r.category,
  weeklyAmount: r.weekly_amount,
});
const toMemberSemester = (r: Row): MemberSemester => ({
  memberId: r.member_id,
  semesterId: r.semester_id,
  category: r.category,
  startWeekNo: r.start_week_no,
});
const toAdjustment = (r: Row): Adjustment => ({
  id: r.id,
  memberId: r.member_id,
  semesterId: r.semester_id,
  amount: r.amount,
  reason: r.reason,
  recordedBy: r.recorded_by,
  createdAt: r.created_at,
});
const toPayment = (r: Row): Payment => ({
  id: r.id,
  receiptNo: r.receipt_no,
  memberId: r.member_id,
  semesterId: r.semester_id,
  amount: r.amount,
  method: r.method,
  ...(r.momo_reference ? { momoReference: r.momo_reference as string } : {}),
  paidOn: r.paid_on,
  ...(r.note ? { note: r.note as string } : {}),
  ...(r.reverses_payment_id ? { reversesPaymentId: r.reverses_payment_id as string } : {}),
  idempotencyKey: r.idempotency_key,
  recordedBy: r.recorded_by,
  createdAt: r.created_at,
});
const toExpense = (r: Row): Expense => ({
  id: r.id,
  ref: r.ref,
  description: r.description,
  category: r.category,
  amount: r.amount,
  paidBy: r.paid_by,
  approvedBy: r.approved_by,
  ...(r.receipt_ref ? { receiptRef: r.receipt_ref as string } : {}),
  date: r.date,
  ...(r.reverses_id ? { reversesId: r.reverses_id as string } : {}),
  recordedBy: r.recorded_by,
  createdAt: r.created_at,
});
const toIncome = (r: Row): OtherIncome => ({
  id: r.id,
  ref: r.ref,
  source: r.source,
  description: r.description,
  amount: r.amount,
  method: r.method,
  date: r.date,
  ...(r.reverses_id ? { reversesId: r.reverses_id as string } : {}),
  recordedBy: r.recorded_by,
  createdAt: r.created_at,
});
const toHandover = (r: Row): Handover => ({
  id: r.id,
  ref: r.ref,
  fromMemberId: r.from_member_id,
  toMemberId: r.to_member_id,
  amount: r.amount,
  recordedAt: r.recorded_at,
  confirmedAt: r.confirmed_at ?? null,
});
const toAudit = (r: Row): AuditEntry => ({
  id: String(r.id),
  actorName: r.actor_name,
  actorPosition: (r.actor_position || null) as Position,
  action: r.action,
  table: r.table_name,
  summary: r.summary,
  createdAt: r.created_at,
});

/* ------------------------------------------------------------------ */
/* Who is signed in, and what they can see                              */
/* ------------------------------------------------------------------ */

const isAdmin = (m: Member) => m.role === "admin" || m.role === "super_admin";
const today = () => localToday();

export async function getCurrentMember(): Promise<Member | null> {
  const {
    data: { session },
  } = await sb().auth.getSession();
  if (!session) return null;
  const { data: row, error } = await sb()
    .from("members")
    .select("*")
    .eq("auth_user_id", session.user.id)
    .maybeSingle();
  if (error) throw toApiError(error);
  if (!row || !row.is_active) return null;
  const member = toMember(row);
  // Officer powers count only once the officer has a 6-digit PIN. Until then, show the member
  // view with a prompt to set one (the database refuses officer actions anyway).
  if (isAdmin(member)) {
    const { data: status } = await sb().rpc("my_pin_status");
    if ((status as { needs_officer_pin?: boolean } | null)?.needs_officer_pin) {
      return { ...member, role: "member", position: null, officerPending: true };
    }
  }
  return member;
}

interface Context {
  me: Member;
  s: Snapshot;
}

/** Many screens ask at once after a change; one load answers them all for a moment. */
const FRESH_MS = 2500;
let cache: { at: number; value: Promise<Context> } | null = null;

function changed() {
  cache = null;
}

async function load(): Promise<Context> {
  if (cache && Date.now() - cache.at < FRESH_MS) return cache.value;
  const value = loadNow();
  cache = { at: Date.now(), value };
  value.catch(() => {
    if (cache?.value === value) cache = null;
  });
  return value;
}

async function loadNow(): Promise<Context> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  const officer = isAdmin(me);
  const none = Promise.resolve([] as Row[]);
  const [members, officers, semesters, weeks, rates, ms, adjustments, payments, expenses, income, handovers] =
    await Promise.all([
      officer ? all("members", ["member_code"]) : Promise.resolve([] as Row[]),
      run<Row[]>(sb().rpc("list_officers")),
      all("semesters", ["starts_on", "id"]),
      all("semester_weeks", ["semester_id", "week_no"]),
      all("dues_rates", ["semester_id", "category"]),
      all("member_semesters", ["semester_id", "member_id"]),
      all("adjustments", ["id"]),
      all("payments", ["id"]),
      officer ? all("expenses", ["id"]) : none,
      officer ? all("other_income", ["id"]) : none,
      officer ? all("handovers", ["id"]) : none,
    ]);

  // Members see only themselves; officer names come from the short public list.
  const people = officer ? members.map(toMember) : [me];
  for (const o of officers) {
    if (!people.some((p) => p.id === o.id)) people.push(toMember(o));
  }
  return {
    me,
    s: {
      members: people,
      semesters: semesters.map(toSemester),
      weeks: weeks.map(toWeek),
      rates: rates.map(toRate),
      memberSemesters: ms.map(toMemberSemester),
      adjustments: adjustments.map(toAdjustment),
      payments: payments.map(toPayment),
      expenses: expenses.map(toExpense),
      income: income.map(toIncome),
      handovers: handovers.map(toHandover),
    },
  };
}

async function asAdmin(): Promise<Context> {
  const ctx = await load();
  if (!isAdmin(ctx.me)) throw new ApiError("You don't have access to this page.", "forbidden");
  return ctx;
}

async function asSuperAdmin(): Promise<Context> {
  const ctx = await load();
  if (ctx.me.role !== "super_admin")
    throw new ApiError("Only the Director can do this.", "forbidden");
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Checks that give clear messages before the database is asked         */
/* ------------------------------------------------------------------ */

function requireText(value: string | undefined, label: string, min = 3, max = 200): string {
  const text = (value ?? "").trim();
  if (text.length < min) throw new ApiError(`${label} is required.`, "invalid");
  if (text.length > max) throw new ApiError(`${label} is too long (${max} letters at most).`, "invalid");
  return text;
}

function requirePositiveAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw new ApiError("Enter an amount greater than zero.", "invalid");
}

function findSemester(s: Snapshot, id: string): Semester {
  const semester = s.semesters.find((x) => x.id === id);
  if (!semester) throw new ApiError("That semester could not be found.", "not_found");
  return semester;
}

function requireOpenSemester(s: Snapshot, id: string): Semester {
  const semester = findSemester(s, id);
  if (semester.isClosed)
    throw new ApiError(
      `${semester.name} is closed. Money can no longer be recorded against it.`,
      "closed",
    );
  return semester;
}

function findMember(s: Snapshot, id: string): Member {
  const member = s.members.find((m) => m.id === id);
  if (!member) throw new ApiError("That member could not be found.", "not_found");
  return member;
}

function validatePin(pin: string) {
  if (!/^(\d{4}|\d{6})$/.test(pin))
    throw new ApiError("Your PIN must be 4 digits (6 for officers).", "invalid");
  if (isWeakPin(pin)) throw new ApiError(WEAK_PIN_MESSAGE, "weak_pin");
}

function notInFuture(date: IsoDate, what: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError("Choose a date.", "invalid");
  if (date > today()) throw new ApiError(`${what} cannot be in the future.`, "invalid");
}

/* ------------------------------------------------------------------ */
/* Signing in                                                           */
/* ------------------------------------------------------------------ */

async function pinAuth(body: Record<string, string>): Promise<Session> {
  changed();
  await sb().auth.signOut({ scope: "local" });
  const { data, error } = await sb().functions.invoke("pin-auth", { body });
  if (error && !data)
    throw new ApiError("Sign-in isn't working right now. Please try again in a minute.");
  if (!data?.ok) throw new ApiError(data?.error ?? "That member ID or PIN isn't right.", "wrong_pin");
  const { error: sessionError } = await sb().auth.setSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  if (sessionError)
    throw new ApiError("Sign-in isn't working right now. Please try again in a minute.");
  const member = await getCurrentMember();
  if (!member) throw new ApiError("This membership is no longer active.", "inactive");
  return { member };
}

export async function signInMember(memberCode: string, pin: string): Promise<Session> {
  if (!pin) throw new ApiError("Enter your PIN.", "invalid");
  return pinAuth({ action: "login", memberCode: normalizeMemberCode(memberCode), pin });
}

export async function activateMember(
  memberCode: string,
  setupCode: string,
  newPin: string,
): Promise<Session> {
  validatePin(newPin);
  return pinAuth({
    action: "activate",
    memberCode: normalizeMemberCode(memberCode),
    setupCode: setupCode.trim(),
    pin: newPin,
  });
}

export async function signOut(): Promise<void> {
  changed();
  await sb().auth.signOut({ scope: "local" });
}

export async function changePin(currentPin: string, newPin: string): Promise<void> {
  validatePin(newPin);
  if (newPin === currentPin)
    throw new ApiError("Choose a PIN that is different from your current one.", "invalid");
  await run(sb().rpc("change_pin", { p_current: currentPin, p_new: newPin }));
  changed();
}

/** Profile pictures this person may see: their own, or everyone's for officers (the database decides). */
export async function getMemberPhotos(): Promise<Record<string, string>> {
  const { data, error } = await sb().from("member_photos").select("member_id, image");
  if (error) throw toApiError(error);
  return Object.fromEntries((data ?? []).map((r: { member_id: string; image: string }) => [r.member_id, r.image]));
}

/** Sets or removes your own profile picture (a small square image, as a data URL). */
export async function updateMyProfile(input: MyProfileUpdate): Promise<Member> {
  await run(
    sb().rpc("update_my_profile", {
      p: {
        drive: input.drive,
        drive_interests: input.driveInterests.join(", "),
        phone: input.phone,
        birth_day: input.birthDay,
        birth_month: input.birthMonth,
        level: input.level,
        course: input.course,
        hall: input.hall,
        experience: input.experience,
        experience_notes: input.experienceNotes,
      },
    }),
  );
  changed();
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "auth");
  return me;
}

export async function setMyPhoto(image: string | null): Promise<void> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "auth");
  if (image === null) {
    const { error } = await sb().from("member_photos").delete().eq("member_id", me.id);
    if (error) throw toApiError(error);
  } else {
    if (!/^data:image\/(webp|jpeg|png);base64,/.test(image) || image.length > 150_000)
      throw new ApiError("That picture couldn't be used. Try another one.", "invalid");
    const { error } = await sb()
      .from("member_photos")
      .upsert({ member_id: me.id, image, updated_at: new Date().toISOString() });
    if (error) throw toApiError(error);
  }
  changed();
}

/** Signs this account out on every other phone and computer; this one stays signed in. */
export async function signOutOtherDevices(): Promise<void> {
  const { error } = await sb().auth.signOut({ scope: "others" });
  if (error) throw toApiError(error);
}

/* ------------------------------------------------------------------ */
/* My dues                                                              */
/* ------------------------------------------------------------------ */

export async function getMyDues(semesterId: string): Promise<MyDues | null> {
  const { me, s } = await load();
  return duesFor(s, me.id, semesterId, today());
}

export async function getMyPayments(semesterId: string): Promise<PaymentRow[]> {
  const { me, s } = await load();
  return s.payments
    .filter((p) => p.memberId === me.id && p.semesterId === semesterId)
    .sort(byNewest)
    .map((p) => paymentRow(s, p));
}

export async function listSemesters(): Promise<Semester[]> {
  const { s } = await load();
  return [...s.semesters].sort((a, b) => b.startsOn.localeCompare(a.startsOn));
}

export async function getCurrentSemester(): Promise<SemesterDetail | null> {
  const { s } = await load();
  const t = today();
  const semester = currentSemesterRecord(s, t);
  return semester ? semesterDetail(s, semester, t) : null;
}

/* ------------------------------------------------------------------ */
/* Members                                                              */
/* ------------------------------------------------------------------ */

export async function listMembers(filters: MemberFilters = {}): Promise<MemberListItem[]> {
  const { s } = await asAdmin();
  const t = today();
  const semesterId = currentSemesterRecord(s, t)?.id ?? null;
  const search = filters.search?.trim().toLowerCase() ?? "";
  const searchCode = normalizeMemberCode(search).toLowerCase();
  return s.members
    .filter((m) => filters.includeInactive || m.isActive)
    .filter((m) => !filters.drive || m.drive === filters.drive)
    .filter(
      (m) =>
        !search ||
        m.fullName.toLowerCase().includes(search) ||
        m.memberCode.toLowerCase().includes(search) ||
        m.memberCode.toLowerCase() === searchCode ||
        m.phone.replace(/\s/g, "").includes(search.replace(/\s/g, "")),
    )
    .map((m) => listItem(s, m, semesterId, t))
    .filter((item) => !filters.status || item.status === filters.status)
    .sort((a, b) => a.member.fullName.localeCompare(b.member.fullName));
}

export async function getMember(id: string): Promise<MemberDetail> {
  const { me, s } = await load();
  if (me.id !== id && !isAdmin(me))
    throw new ApiError("You don't have access to this page.", "forbidden");
  const member = findMember(s, id);
  const t = today();
  const semesterId = currentSemesterRecord(s, t)?.id ?? null;
  return {
    member,
    semesterId,
    memberSemester:
      s.memberSemesters.find((x) => x.memberId === id && x.semesterId === semesterId) ?? null,
    dues: semesterId ? duesFor(s, id, semesterId, t) : null,
    payments: s.payments
      .filter((p) => p.memberId === id && (!semesterId || p.semesterId === semesterId))
      .sort(byNewest)
      .map((p) => paymentRow(s, p)),
    adjustments: s.adjustments
      .filter((a) => a.memberId === id && (!semesterId || a.semesterId === semesterId))
      .sort(byNewest)
      .map((a) => adjustmentRow(s, a)),
  };
}

export async function addMember(input: NewMemberInput): Promise<Member> {
  const { s } = await asAdmin();
  const fullName = requireText(input.fullName, "Full name", 2, 100);
  const drive = requireText(input.drive, "Drive", 1, 60);
  const phone = input.phone.trim();
  if (phone.length > 20) throw new ApiError("That phone number is too long.", "invalid");
  const row = await run<Row>(
    sb()
      .from("members")
      .insert({
        full_name: fullName,
        phone,
        drive,
        category: input.category,
        portfolio: (input.portfolio ?? "").trim().slice(0, 60),
      })
      .select()
      .single(),
  );
  changed();
  const semester = currentSemesterRecord(s, today());
  if (semester && !semester.isClosed) {
    const maxWeek = weeksOf(s, semester.id).length || 1;
    await run(
      sb()
        .from("member_semesters")
        .insert({
          member_id: row.id,
          semester_id: semester.id,
          category: input.category,
          start_week_no: Math.min(Math.max(1, Math.round(input.startWeekNo)), maxWeek),
        }),
    );
  }
  return toMember(row);
}

export async function updateMember(id: string, patch: MemberUpdate): Promise<Member> {
  const { s } = await asAdmin();
  const member = findMember(s, id);
  const update: Row = {};
  if (patch.fullName !== undefined) update.full_name = requireText(patch.fullName, "Full name", 2, 100);
  if (patch.phone !== undefined) {
    const phone = patch.phone.trim();
    if (phone.length > 20) throw new ApiError("That phone number is too long.", "invalid");
    update.phone = phone;
  }
  if (patch.drive !== undefined) update.drive = requireText(patch.drive, "Drive", 1, 60);
  if (patch.category !== undefined) update.category = patch.category;
  if (patch.portfolio !== undefined) {
    const portfolio = patch.portfolio.trim();
    if (portfolio.length > 60) throw new ApiError("Portfolio is too long (60 letters at most).", "invalid");
    update.portfolio = portfolio;
  }
  if (patch.profile) Object.assign(update, profileColumns(patch.profile));
  const row = await run<Row>(sb().from("members").update(update).eq("id", id).select().single());
  changed();
  // The category for the current semester follows, so the right weekly rate applies.
  if (patch.category !== undefined && patch.category !== member.category) {
    const semester = currentSemesterRecord(s, today());
    const onRoll =
      semester && s.memberSemesters.some((x) => x.memberId === id && x.semesterId === semester.id);
    if (semester && onRoll && !semester.isClosed) {
      await run(
        sb()
          .from("member_semesters")
          .update({ category: patch.category })
          .eq("member_id", id)
          .eq("semester_id", semester.id),
      );
    }
  }
  if (patch.startWeekNo !== undefined) {
    const semester = currentSemesterRecord(s, today());
    const ms = semester && s.memberSemesters.find((x) => x.memberId === id && x.semesterId === semester.id);
    const weeks = semester ? weeksOf(s, semester.id).length : 0;
    if (semester && ms && patch.startWeekNo !== ms.startWeekNo) {
      if (semester.isClosed) throw new ApiError("This semester is closed.", "closed");
      if (!Number.isInteger(patch.startWeekNo) || patch.startWeekNo < 1 || patch.startWeekNo > weeks)
        throw new ApiError(`Choose a week from 1 to ${weeks}.`, "invalid");
      await run(
        sb()
          .from("member_semesters")
          .update({ start_week_no: patch.startWeekNo })
          .eq("member_id", id)
          .eq("semester_id", semester.id),
      );
      changed();
    }
  }
  return toMember(row);
}

export async function deactivateMember(id: string, leftOn: IsoDate): Promise<Member> {
  const { me } = await asAdmin();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(leftOn)) throw new ApiError("Choose the date they left.", "invalid");
  if (id === me.id) throw new ApiError("You cannot deactivate your own account.", "invalid");
  const row = await run<Row>(
    sb().from("members").update({ is_active: false, left_on: leftOn }).eq("id", id).select().single(),
  );
  changed();
  return toMember(row);
}

/* ------------------------------------------------------------------ */
/* Money: dues payments and adjustments                                 */
/* ------------------------------------------------------------------ */

async function paymentById(id: string): Promise<PaymentRow> {
  changed();
  const { s } = await load();
  const payment = s.payments.find((p) => p.id === id);
  if (!payment) throw new ApiError("That payment could not be found.", "not_found");
  return paymentRow(s, payment);
}

export async function recordPayment(input: RecordPaymentInput): Promise<PaymentRow> {
  const { s } = await asAdmin();
  // A retried submission returns the payment that was already recorded.
  const existing = s.payments.find((p) => p.idempotencyKey === input.idempotencyKey);
  if (existing) return paymentRow(s, existing);

  requirePositiveAmount(input.amount);
  if (input.amount > 200_000)
    throw new ApiError("One payment can't be more than GH₵ 2,000. Split it into two.", "invalid");
  requireOpenSemester(s, input.semesterId);
  const member = findMember(s, input.memberId);
  if (!s.memberSemesters.some((x) => x.memberId === member.id && x.semesterId === input.semesterId))
    throw new ApiError(`${member.fullName} is not on the roll for this semester.`, "invalid");
  const momoReference = input.momoReference?.trim();
  if (input.method === "momo" && !momoReference)
    throw new ApiError("Enter the MoMo transaction ID.", "invalid");
  notInFuture(input.paidOn, "The payment date");
  const note = input.note?.trim();

  const { data, error } = await sb()
    .from("payments")
    .insert({
      member_id: member.id,
      semester_id: input.semesterId,
      amount: input.amount,
      method: input.method,
      momo_reference: input.method === "momo" ? momoReference : null,
      paid_on: input.paidOn,
      note: note ? note.slice(0, 300) : null,
      idempotency_key: input.idempotencyKey,
    })
    .select("id")
    .single();
  if (error) {
    // Sent twice (say, on a weak connection): the first one already went through.
    if (error.code === "23505" && /idempotency/i.test(error.message)) {
      changed();
      const again = (await load()).s.payments.find((p) => p.idempotencyKey === input.idempotencyKey);
      if (again) return paymentById(again.id);
    }
    throw toApiError(error);
  }
  return paymentById((data as Row).id);
}

export async function reversePayment(id: string, reason: string): Promise<PaymentRow> {
  const { s } = await asAdmin();
  const original = s.payments.find((p) => p.id === id);
  if (!original) throw new ApiError("That payment could not be found.", "not_found");
  if (original.reversesPaymentId)
    throw new ApiError("A reversal cannot itself be voided. Record a new payment instead.", "invalid");
  if (s.payments.some((p) => p.reversesPaymentId === id))
    throw new ApiError(`${original.receiptNo} has already been voided.`, "invalid");
  const why = requireText(reason, "A reason", 3, 300);
  requireOpenSemester(s, original.semesterId);
  const row = await run<Row>(
    sb()
      .from("payments")
      .insert({
        member_id: original.memberId,
        semester_id: original.semesterId,
        amount: -original.amount,
        method: original.method,
        momo_reference: original.momoReference ?? null,
        paid_on: today(),
        note: why,
        reverses_payment_id: original.id,
        idempotency_key: `reverse:${original.id}`,
      })
      .select("id")
      .single(),
  );
  return paymentById(row.id);
}

export async function addAdjustment(input: AdjustmentInput): Promise<AdjustmentRow> {
  const { s } = await asAdmin();
  if (!Number.isSafeInteger(input.amount) || input.amount === 0)
    throw new ApiError("Enter an amount greater than zero.", "invalid");
  const why = requireText(input.reason, "A reason", 3, 300);
  requireOpenSemester(s, input.semesterId);
  findMember(s, input.memberId);
  const row = await run<Row>(
    sb()
      .from("adjustments")
      .insert({
        member_id: input.memberId,
        semester_id: input.semesterId,
        amount: input.amount,
        reason: why,
      })
      .select()
      .single(),
  );
  changed();
  return adjustmentRow((await load()).s, toAdjustment(row));
}

/* ------------------------------------------------------------------ */
/* Money: expenses, other income, handovers                             */
/* ------------------------------------------------------------------ */

async function expenseById(id: string): Promise<ExpenseRow> {
  changed();
  const { s } = await load();
  const expense = s.expenses.find((e) => e.id === id);
  if (!expense) throw new ApiError("That expense could not be found.", "not_found");
  return expenseRow(s, expense);
}

async function incomeById(id: string): Promise<IncomeRow> {
  changed();
  const { s } = await load();
  const income = s.income.find((i) => i.id === id);
  if (!income) throw new ApiError("That income could not be found.", "not_found");
  return incomeRow(s, income);
}

export async function recordExpense(input: ExpenseInput): Promise<ExpenseRow> {
  await asAdmin();
  requirePositiveAmount(input.amount);
  notInFuture(input.date, "The expense date");
  const row = await run<Row>(
    sb()
      .from("expenses")
      .insert({
        description: requireText(input.description, "A description"),
        category: requireText(input.category, "A category", 1, 60),
        amount: input.amount,
        paid_by: requireText(input.paidBy, "Who paid", 2, 80),
        approved_by: requireText(input.approvedBy, "Who approved it", 2, 80),
        receipt_ref: input.receiptRef?.trim() ? input.receiptRef.trim().slice(0, 80) : null,
        date: input.date,
      })
      .select("id")
      .single(),
  );
  return expenseById(row.id);
}

export async function reverseExpense(id: string, reason: string): Promise<ExpenseRow> {
  const { s } = await asAdmin();
  const original = s.expenses.find((e) => e.id === id);
  if (!original) throw new ApiError("That expense could not be found.", "not_found");
  if (original.reversesId) throw new ApiError("A reversal cannot itself be voided.", "invalid");
  if (s.expenses.some((e) => e.reversesId === id))
    throw new ApiError(`${original.ref} has already been voided.`, "invalid");
  const why = requireText(reason, "A reason");
  const row = await run<Row>(
    sb()
      .from("expenses")
      .insert({
        description: why,
        category: original.category,
        amount: -original.amount,
        paid_by: original.paidBy,
        approved_by: original.approvedBy,
        receipt_ref: original.receiptRef ?? null,
        date: today(),
        reverses_id: original.id,
      })
      .select("id")
      .single(),
  );
  return expenseById(row.id);
}

export async function recordIncome(input: IncomeInput): Promise<IncomeRow> {
  await asAdmin();
  requirePositiveAmount(input.amount);
  notInFuture(input.date, "The date");
  const row = await run<Row>(
    sb()
      .from("other_income")
      .insert({
        source: input.source,
        description: requireText(input.description, "A description"),
        amount: input.amount,
        method: input.method,
        date: input.date,
      })
      .select("id")
      .single(),
  );
  return incomeById(row.id);
}

export async function reverseIncome(id: string, reason: string): Promise<IncomeRow> {
  const { s } = await asAdmin();
  const original = s.income.find((i) => i.id === id);
  if (!original) throw new ApiError("That income could not be found.", "not_found");
  if (original.reversesId) throw new ApiError("A reversal cannot itself be voided.", "invalid");
  if (s.income.some((i) => i.reversesId === id))
    throw new ApiError(`${original.ref} has already been voided.`, "invalid");
  const why = requireText(reason, "A reason");
  const row = await run<Row>(
    sb()
      .from("other_income")
      .insert({
        source: original.source,
        description: why,
        amount: -original.amount,
        method: original.method,
        date: today(),
        reverses_id: original.id,
      })
      .select("id")
      .single(),
  );
  return incomeById(row.id);
}

export async function recordHandover(input: HandoverInput): Promise<HandoverRow> {
  const { me, s } = await asAdmin();
  requirePositiveAmount(input.amount);
  const to = findMember(s, input.toMemberId);
  if (to.id === me.id) throw new ApiError("Choose someone other than yourself.", "invalid");
  if (!isAdmin(to)) throw new ApiError("Cash can only be handed to an officer.", "invalid");
  const holding = cashPosition(s).holders.find((h) => h.memberId === me.id)?.holding ?? 0;
  if (input.amount > holding)
    throw new ApiError(
      `You are only holding GH₵ ${(Math.max(0, holding) / 100).toFixed(2)} in cash.`,
      "invalid",
    );
  const row = await run<Row>(
    sb()
      .from("handovers")
      .insert({ from_member_id: me.id, to_member_id: to.id, amount: input.amount })
      .select()
      .single(),
  );
  changed();
  return handoverRow((await load()).s, toHandover(row));
}

export async function confirmHandover(id: string): Promise<HandoverRow> {
  const { me, s } = await asAdmin();
  const handover = s.handovers.find((h) => h.id === id);
  if (!handover) throw new ApiError("That handover could not be found.", "not_found");
  if (handover.toMemberId !== me.id)
    throw new ApiError(
      `Only ${findMember(s, handover.toMemberId).fullName} can confirm receiving this cash.`,
      "forbidden",
    );
  if (handover.confirmedAt) throw new ApiError(`${handover.ref} was already confirmed.`, "invalid");
  // The database stamps the time itself; this value only marks the change.
  const row = await run<Row>(
    sb()
      .from("handovers")
      .update({ confirmed_at: new Date().toISOString() })
      .eq("id", id)
      .select()
      .single(),
  );
  changed();
  return handoverRow((await load()).s, toHandover(row));
}

export async function getCashPosition(): Promise<CashPosition> {
  const { s } = await asAdmin();
  return cashPosition(s);
}

/* ------------------------------------------------------------------ */
/* Today, dashboard and reports                                         */
/* ------------------------------------------------------------------ */

export async function getToday(): Promise<TodayReport> {
  const { me, s } = await asAdmin();
  return todayReport(s, me.id, today());
}

export async function getDashboard(semesterId: string): Promise<Dashboard> {
  const { s } = await asAdmin();
  return dashboard(s, findSemester(s, semesterId), today());
}

export async function getReport(from: IsoDate, to: IsoDate): Promise<Report> {
  const { s } = await asAdmin();
  if (from > to) throw new ApiError("The start date must be on or before the end date.", "invalid");
  return report(s, from, to);
}

/* ------------------------------------------------------------------ */
/* Semester settings (the Director)                                     */
/* ------------------------------------------------------------------ */

export async function saveSemester(input: SemesterInput): Promise<SemesterDetail> {
  // Any officer may start a semester or change its name and dates; the server moves the weeks.
  const { s } = await asAdmin();
  const name = requireText(input.name, "A name", 2, 60);
  if (!input.startsOn || !input.endsOn || input.startsOn >= input.endsOn)
    throw new ApiError("The semester must end after it starts.", "invalid");
  if (input.id && findSemester(s, input.id).isClosed)
    throw new ApiError("A closed semester cannot be changed.", "closed");
  const semesterId = await run<string>(
    sb().rpc("save_semester", {
      p_id: input.id ?? null,
      p_name: name,
      p_starts: input.startsOn,
      p_ends: input.endsOn,
    }),
  );
  changed();
  const fresh = (await load()).s;
  return semesterDetail(fresh, findSemester(fresh, semesterId), today());
}

export async function setWeekCounts(
  weekId: string,
  counts: boolean,
  label?: string,
): Promise<SemesterWeek> {
  // Any officer may name a week and switch its dues; the database allows only those two changes.
  const { s } = await asAdmin();
  const week = s.weeks.find((w) => w.id === weekId);
  if (!week) throw new ApiError("That week could not be found.", "not_found");
  requireOpenSemester(s, week.semesterId);
  const text = label?.trim().slice(0, 40) || null;
  const row = await run<Row>(
    sb().from("semester_weeks").update({ counts, label: text }).eq("id", weekId).select().single(),
  );
  changed();
  return toWeek(row);
}

export async function setRates(semesterId: string, rates: RatesInput): Promise<SemesterDetail> {
  const { s } = await asSuperAdmin();
  const semester = requireOpenSemester(s, semesterId);
  for (const category of ["executive", "member"] as const) {
    const amount = rates[category];
    if (!Number.isSafeInteger(amount) || amount < 0)
      throw new ApiError("Rates must be zero or more.", "invalid");
  }
  await run(
    sb()
      .from("dues_rates")
      .upsert(
        (["executive", "member"] as const).map((category) => ({
          semester_id: semesterId,
          category,
          weekly_amount: rates[category],
        })),
        { onConflict: "semester_id,category" },
      ),
  );
  changed();
  const fresh = (await load()).s;
  return semesterDetail(fresh, findSemester(fresh, semester.id), today());
}

export async function closeSemester(semesterId: string): Promise<Semester> {
  const { s } = await asSuperAdmin();
  const semester = findSemester(s, semesterId);
  if (semester.isClosed) throw new ApiError(`${semester.name} is already closed.`, "invalid");
  const row = await run<Row>(
    sb().from("semesters").update({ is_closed: true }).eq("id", semesterId).select().single(),
  );
  changed();
  return toSemester(row);
}

/* ------------------------------------------------------------------ */
/* Accounts and roles                                                   */
/* ------------------------------------------------------------------ */

export async function issueSetupCode(memberId: string): Promise<SetupCodeResult> {
  const { s } = await asAdmin();
  const member = findMember(s, memberId);
  if (!member.isActive) throw new ApiError("This member is no longer active.", "inactive");
  const setupCode = await run<string>(sb().rpc("issue_setup_code", { p_member: memberId }));
  changed();
  // The code is shown once, here, and is never saved on this device.
  return { setupCode, expiresAt: new Date(Date.now() + SETUP_CODE_DAYS * DAY_MS).toISOString() };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SETUP_CODE_DAYS = 7;

/** Setup codes for many people at once, e.g. everyone who hasn't signed in yet. */
export async function issueSetupCodes(memberIds: string[]): Promise<SetupCodeListItem[]> {
  const { s } = await asAdmin();
  const people = memberIds.map((id) => findMember(s, id)).filter((m) => m.isActive);
  const out: SetupCodeListItem[] = [];
  for (const m of people) {
    const setupCode = await run<string>(sb().rpc("issue_setup_code", { p_member: m.id }));
    out.push({
      memberId: m.id,
      memberCode: m.memberCode,
      fullName: m.fullName,
      phone: m.phone,
      setupCode,
      expiresAt: new Date(Date.now() + SETUP_CODE_DAYS * DAY_MS).toISOString(),
    });
  }
  changed();
  return out;
}

export async function unlockMember(memberId: string): Promise<Member> {
  await asAdmin();
  await run(sb().rpc("unlock_member", { p_member: memberId }));
  changed();
  const row = await run<Row>(sb().from("members").select("*").eq("id", memberId).single());
  return toMember(row);
}

export async function setRole(memberId: string, role: Role, position: Position): Promise<Member> {
  const { s } = await asSuperAdmin();
  const member = findMember(s, memberId);
  const finalPosition = role === "member" ? null : position;
  if (role !== "member" && !finalPosition)
    throw new ApiError("Choose their position.", "invalid");
  // Each office is held by one person at a time.
  const holder = finalPosition
    ? s.members.find((m) => m.id !== member.id && m.isActive && m.position === finalPosition)
    : undefined;
  if (holder)
    throw new ApiError(
      `${holder.fullName} is the ${finalPosition} now. Change their role first.`,
      "invalid",
    );
  const row = await run<Row>(
    sb()
      .from("members")
      .update({ role, position: finalPosition })
      .eq("id", memberId)
      .select()
      .single(),
  );
  changed();
  return toMember(row);
}

export async function listAudit(filters: AuditFilters = {}): Promise<AuditEntry[]> {
  await asSuperAdmin();
  let q = sb().from("audit_logs").select("*").order("id", { ascending: false }).limit(1000);
  if (filters.table) q = q.eq("table_name", filters.table);
  const rows = (await run<Row[]>(q)).map(toAudit);
  // Searching here, not in the database, keeps typed text out of the query.
  const search = filters.search?.trim().toLowerCase() ?? "";
  return rows
    .filter((a) => !search || `${a.actorName} ${a.action} ${a.summary}`.toLowerCase().includes(search))
    .slice(0, 300);
}

/* ------------------------------------------------------------------ */
/* Live updates                                                         */
/* ------------------------------------------------------------------ */

const WATCHED = [
  "payments",
  "adjustments",
  "expenses",
  "other_income",
  "handovers",
  "members",
  "member_semesters",
  "semester_weeks",
  "dues_rates",
  "semesters",
  "rehearsals",
  "attendance",
  "excuse_requests",
  "drive_heads",
  "posts",
  "post_comments",
  "post_likes",
];

/**
 * Calls onChange whenever something this person may see changes in the database, so screens
 * refresh within a second or two without anyone pulling down. The database's rules still
 * apply: members only hear about their own records.
 */
export function subscribeToChanges(onChange: () => void): () => void {
  const channel = sb().channel(`his-theatre-${Math.random().toString(36).slice(2)}`);
  for (const table of WATCHED) {
    channel.on("postgres_changes", { event: "*", schema: "public", table }, () => {
      changed();
      onChange();
    });
  }
  channel.subscribe();
  return () => {
    void sb().removeChannel(channel);
  };
}

/* ------------------------------------------------------------------ */
/* Demo-only tools: never available on real data                        */
/* ------------------------------------------------------------------ */

export async function devPreviewAs(_memberCode: string): Promise<Session> {
  throw new ApiError("Preview is only available on demo data.", "forbidden");
}

export async function devResetMockData(): Promise<void> {
  throw new ApiError("Reset is only available on demo data.", "forbidden");
}

/* ------------------------------------------------------------------ */
/* Attendance and drive heads                                           */
/* ------------------------------------------------------------------ */

const toRehearsal = (r: Row): Rehearsal => ({
  id: r.id,
  semesterId: r.semester_id,
  heldOn: r.held_on,
  kind: r.kind,
  drive: r.drive ?? null,
  title: r.title ?? "",
  startsAt: r.starts_at ? String(r.starts_at).slice(0, 5) : null,
  isCancelled: r.is_cancelled,
  cancelReason: r.cancel_reason ?? null,
  rollTaken: r.roll_taken ?? false,
});

async function rehearsalsOf(semesterId: string): Promise<Rehearsal[]> {
  const rows = await run<Row[]>(
    sb().from("rehearsals").select("*").eq("semester_id", semesterId).order("held_on").order("starts_at"),
  );
  return rows.map(toRehearsal);
}

/** Everything from one table for a semester's rehearsals, a page at a time. */
async function forSemester(table: string, columns: string, semesterId: string, memberId?: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = sb().from(table).select(`${columns}, rehearsals!inner(semester_id)`).eq("rehearsals.semester_id", semesterId);
    if (memberId) q = q.eq("member_id", memberId);
    const rows = await run<Row[]>(q.order("rehearsal_id").order("member_id").range(from, from + PAGE - 1));
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

async function windowFor(member: Member, semesterId: string): Promise<MemberWindow> {
  const [ms, weeks] = await Promise.all([
    run<Row | null>(
      sb().from("member_semesters").select("start_week_no").eq("member_id", member.id).eq("semester_id", semesterId).maybeSingle(),
    ),
    run<Row[]>(sb().from("semester_weeks").select("week_no, week_start").eq("semester_id", semesterId)),
  ]);
  const start = ms ? weeks.find((w) => w.week_no === ms.start_week_no)?.week_start ?? null : null;
  return { drives: attendanceDrives(member.drive), from: start, until: member.leftOn };
}

async function attendanceOf(member: Member, semesterId: string): Promise<MyAttendance> {
  const [rehearsals, marks, excuses, w] = await Promise.all([
    rehearsalsOf(semesterId),
    forSemester("attendance", "rehearsal_id, status, marked_at", semesterId, member.id),
    forSemester("excuse_requests", "rehearsal_id, reason, status", semesterId, member.id),
    windowFor(member, semesterId),
  ]);
  const days = buildDays(
    rehearsals,
    new Map(marks.map((m) => [m.rehearsal_id, { status: m.status, markedAt: m.marked_at }])),
    new Map(excuses.map((e) => [e.rehearsal_id, { reason: e.reason, status: e.status }])),
    w,
    today(),
  );
  return { semesterId, days, summary: summarize(days), next: nextRehearsal(days) };
}

/** Powers held by office or given ("attendance", "news"); [] before the database has them. */
async function myPowers(): Promise<MemberPower[]> {
  return (await run<MemberPower[] | null>(sb().rpc("my_powers")).catch(() => null)) ?? [];
}

export async function getAttendanceAccess(): Promise<AttendanceAccess> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  const [led, rules, powers] = await Promise.all([
    run<string[] | null>(sb().rpc("my_led_drives")),
    run<Record<string, string> | null>(sb().rpc("attendance_rules")).catch(() => null),
    myPowers(),
  ]);
  const isOfficer = isAdmin(me);
  const coversAll = isOfficer || powers.includes("attendance");
  return {
    canTake: coversAll || (led ?? []).length > 0,
    isOfficer,
    isDirector: me.role === "super_admin",
    coversAll,
    rules: {
      headDays: Number(rules?.attendance_head_days ?? DEFAULT_ATTENDANCE_RULES.headDays),
      officerDays: Number(rules?.attendance_officer_days ?? DEFAULT_ATTENDANCE_RULES.officerDays),
      catchUpBefore: rules?.attendance_catchup_before ?? DEFAULT_ATTENDANCE_RULES.catchUpBefore,
      catchUpUntil: rules?.attendance_catchup_until ?? DEFAULT_ATTENDANCE_RULES.catchUpUntil,
    },
    ledDrives: led ?? [],
    myDrives: attendanceDrives(me.drive),
  };
}

export async function getMyAttendance(semesterId: string): Promise<MyAttendance> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  return attendanceOf(me, semesterId);
}

export async function getMemberAttendance(memberId: string, semesterId: string): Promise<MyAttendance> {
  const row = await run<Row>(sb().from("members").select("*").eq("id", memberId).single());
  return attendanceOf(toMember(row), semesterId);
}

export async function listRehearsals(semesterId: string): Promise<Rehearsal[]> {
  return rehearsalsOf(semesterId);
}

export async function getRollCall(rehearsalId: string): Promise<RollCallEntry[]> {
  const rows = await run<Row[]>(sb().rpc("roll_call", { p_rehearsal: rehearsalId }));
  return rows.map((r) => ({
    memberId: r.member_id,
    memberCode: r.member_code,
    fullName: r.full_name,
    drives: r.drives ?? [],
    status: r.status ?? null,
    markedByName: r.marked_by_name ?? null,
    markedAt: r.marked_at ?? null,
    excuse: r.excuse_reason ? { reason: r.excuse_reason, status: r.excuse_status } : null,
  }));
}

export async function markAttendance(rehearsalId: string, marks: AttendanceMarkInput[]): Promise<AttendanceTotals> {
  const totals = await run<Row>(
    sb().rpc("mark_attendance", {
      p_rehearsal: rehearsalId,
      p_marks: marks.map((m) => ({ member_id: m.memberId, status: m.status })),
    }),
  );
  return {
    present: Number(totals.present ?? 0),
    excused: Number(totals.excused ?? 0),
    absent: Number(totals.absent ?? 0),
    changed: Number(totals.changed ?? 0),
    skipped: Number(totals.skipped ?? 0),
  };
}

export async function addRehearsal(input: NewRehearsalInput): Promise<string> {
  return run<string>(
    sb().rpc("add_rehearsal", {
      p_held_on: input.heldOn,
      p_drive: input.drive,
      p_title: input.title.trim(),
      p_starts_at: input.startsAt,
    }),
  );
}

export async function cancelRehearsal(id: string, reason: string, cancel = true): Promise<void> {
  await run(sb().rpc("cancel_rehearsal", { p_id: id, p_reason: reason, p_cancel: cancel }));
}

export async function requestExcuse(rehearsalId: string, reason: string): Promise<void> {
  await run(sb().rpc("request_excuse", { p_rehearsal: rehearsalId, p_reason: reason }));
}

export async function decideExcuse(rehearsalId: string, memberId: string, approve: boolean): Promise<void> {
  await run(sb().rpc("decide_excuse", { p_rehearsal: rehearsalId, p_member: memberId, p_approve: approve }));
}

export async function getAttendanceOverview(
  semesterId: string,
): Promise<{ rows: AttendanceOverviewRow[]; pending: PendingExcuse[] }> {
  const [rehearsals, members, ms, weeks, marks, excuses] = await Promise.all([
    rehearsalsOf(semesterId),
    all("members", ["member_code"]),
    run<Row[]>(sb().from("member_semesters").select("member_id, start_week_no").eq("semester_id", semesterId)),
    run<Row[]>(sb().from("semester_weeks").select("week_no, week_start").eq("semester_id", semesterId)),
    forSemester("attendance", "rehearsal_id, member_id, status, marked_at", semesterId),
    forSemester("excuse_requests", "rehearsal_id, member_id, reason, status", semesterId),
  ]);
  const t = today();
  const startWeek = new Map(ms.map((r) => [r.member_id, r.start_week_no as number]));
  const weekStart = new Map(weeks.map((w) => [w.week_no as number, w.week_start as string]));
  const people = members.map(toMember).filter((m) => startWeek.has(m.id) && (m.isActive || m.leftOn));
  const rows = people.map((m) => {
    const own = marks.filter((x) => x.member_id === m.id);
    const days = buildDays(
      rehearsals,
      new Map(own.map((x) => [x.rehearsal_id, { status: x.status, markedAt: x.marked_at }])),
      new Map(),
      {
        drives: attendanceDrives(m.drive),
        from: weekStart.get(startWeek.get(m.id)!) ?? null,
        until: m.leftOn,
      },
      t,
    );
    return {
      memberId: m.id,
      memberCode: m.memberCode,
      fullName: m.fullName,
      drive: m.drive,
      summary: summarize(days),
      missedInARow: missedInARow(days),
    };
  });
  const byId = new Map(rehearsals.map((r) => [r.id, r]));
  const pending = excuses
    .filter((e) => e.status === "pending" && (byId.get(e.rehearsal_id)?.heldOn ?? "") >= t)
    .map((e) => ({
      rehearsalId: e.rehearsal_id,
      heldOn: byId.get(e.rehearsal_id)!.heldOn,
      memberId: e.member_id,
      fullName: people.find((p) => p.id === e.member_id)?.fullName ?? "Member",
      reason: e.reason,
    }))
    .sort((a, b) => a.heldOn.localeCompare(b.heldOn));
  return { rows, pending };
}

export async function listDriveHeads(): Promise<DriveHead[]> {
  const rows = await run<Row[]>(sb().rpc("list_drive_heads"));
  return rows.map((r) => ({ memberId: r.member_id, fullName: r.full_name, drive: r.drive }));
}

/** Officers: every record behind the screens, for the backup and the dues-start list. */
export async function getOfficerRecords(): Promise<{ snapshot: Snapshot; attendance: AttendanceExportRow[] }> {
  const { s } = await asAdmin();
  const [marks, rehearsals] = await Promise.all([
    all("attendance", ["rehearsal_id", "member_id"]),
    all("rehearsals", ["held_on", "id"]),
  ]);
  const byId = new Map(rehearsals.map((r) => [r.id as string, r]));
  const attendance = marks
    .map((a) => {
      const r = byId.get(a.rehearsal_id);
      return {
        heldOn: (r?.held_on as string) ?? "",
        title: r ? [r.title || (r.kind === "extra" ? "Extra rehearsal" : "Rehearsal"), r.drive].filter(Boolean).join(" · ") : "",
        cancelled: Boolean(r?.is_cancelled),
        memberId: a.member_id as string,
        status: a.status as string,
        markedByName: a.marked_by ? memberName(s, a.marked_by) : "",
        markedAt: (a.marked_at as string) ?? "",
      };
    })
    .sort((x, y) => x.heldOn.localeCompare(y.heldOn));
  return { snapshot: s, attendance };
}

export async function setDriveHead(memberId: string, drive: string, on: boolean): Promise<void> {
  await run(sb().rpc("set_drive_head", { p_member: memberId, p_drive: drive, p_on: on }));
}

export async function listMemberPowers(): Promise<MemberPowerGrant[]> {
  const rows = (await run<Row[] | null>(sb().rpc("list_member_powers")).catch(() => null)) ?? [];
  return rows.map((r) => ({ memberId: r.member_id, fullName: r.full_name, power: r.power }));
}

export async function setMemberPower(memberId: string, power: MemberPower, on: boolean): Promise<void> {
  await run(sb().rpc("set_member_power", { p_member: memberId, p_power: power, p_on: on }));
}

/** Drive names in use (officers see every member's drive; others their own and the ones they lead). */
export async function listDrives(): Promise<string[]> {
  const [rows, led] = await Promise.all([
    run<Row[]>(sb().from("members").select("drive, drive_interests").eq("is_active", true)),
    run<string[] | null>(sb().rpc("my_led_drives")),
  ]);
  const set = new Set<string>([...DRIVES, ...(led ?? [])]);
  for (const r of rows) for (const d of drivesOf(r.drive ?? "", r.drive_interests ?? "")) set.add(d);
  return [...set].sort();
}

/* ------------------------------------------------------------------ */
/* News                                                                 */
/* ------------------------------------------------------------------ */

const toPost = (r: Row): Post => ({
  id: r.id,
  authorId: r.author_id ?? null,
  authorName: r.author_name ?? "His Theatre",
  authorLabel: r.author_label ?? "",
  authorPhoto: r.author_photo ?? null,
  kind: r.kind,
  body: r.body,
  tags: r.tags ?? [],
  drive: r.drive ?? null,
  urgent: r.urgent,
  eventAt: r.event_at ?? null,
  commentsOff: r.comments_off,
  pinned: Boolean(r.pinned_at),
  isTodaysBirthday: r.kind === "birthday" && r.birthday_on === today(),
  birthdayNames: r.birthday_names ?? [],
  imageCount: r.image_count ?? 0,
  createdAt: r.created_at,
  editedAt: r.edited_at ?? null,
  likes: Number(r.likes ?? 0),
  comments: Number(r.comments ?? 0),
  views: Number(r.views ?? 0),
  likedByMe: Boolean(r.liked_by_me),
  seenByMe: Boolean(r.seen_by_me),
});

export async function getNewsAccess(): Promise<NewsAccess> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  const [labels, led, powers] = await Promise.all([
    run<string[] | null>(sb().rpc("my_post_labels")),
    run<string[] | null>(sb().rpc("my_led_drives")),
    myPowers(),
  ]);
  // Officers, and members given the News power (e.g. the General Secretary).
  const isOfficer = isAdmin(me) || powers.includes("news");
  return {
    canPost: isOfficer || (led ?? []).length > 0,
    isOfficer,
    isDirector: me.role === "super_admin",
    labels: labels ?? [],
    drives: isOfficer ? await listDrives() : (led ?? []),
  };
}

export async function getNewsFeed(opts: { before?: string | null; tag?: string | null } = {}): Promise<Post[]> {
  const rows = await run<Row[]>(
    sb().rpc("news_feed", { p_before: opts.before ?? null, p_tag: opts.tag ?? null, p_limit: 20 }),
  );
  return rows.map(toPost);
}

export async function getPostImages(postId: string): Promise<string[]> {
  const rows = await run<Row[]>(sb().from("post_images").select("image").eq("post_id", postId).order("position"));
  return rows.map((r) => r.image as string);
}

function checkPost(body: string | undefined, tags: string[] | undefined) {
  if (body !== undefined) {
    const t = body.trim();
    if (!t) throw new ApiError("Write something to post.", "invalid");
    if (t.length > 2000) throw new ApiError("Posts can be up to 2,000 letters.", "invalid");
  }
  if (tags && tags.length > 5) throw new ApiError("Up to 5 tags.", "invalid");
}

export async function createPost(input: PostInput): Promise<string> {
  checkPost(input.body, input.tags);
  if (input.images.length > 4) throw new ApiError("Up to 4 pictures.", "invalid");
  const row = await run<Row>(
    sb()
      .from("posts")
      .insert({
        body: input.body.trim(),
        tags: input.tags,
        drive: input.drive,
        urgent: input.urgent,
        event_at: input.eventAt,
        author_label: input.authorLabel,
      })
      .select("id")
      .single(),
  );
  if (input.images.length) {
    await run(
      sb()
        .from("post_images")
        .insert(input.images.map((image, position) => ({ post_id: row.id, position, image }))),
    );
  }
  return row.id as string;
}

export async function updatePost(id: string, patch: PostUpdate): Promise<void> {
  checkPost(patch.body, patch.tags);
  const cols: Row = {};
  if (patch.body !== undefined) cols.body = patch.body.trim();
  if (patch.tags !== undefined) cols.tags = patch.tags;
  if (patch.eventAt !== undefined) cols.event_at = patch.eventAt;
  if (patch.commentsOff !== undefined) cols.comments_off = patch.commentsOff;
  const rows = await run<Row[]>(sb().from("posts").update(cols).eq("id", id).select("id"));
  if (!rows.length) throw new ApiError("Only the person who posted can change it.", "forbidden");
}

export async function deletePost(id: string): Promise<void> {
  const rows = await run<Row[]>(sb().from("posts").delete().eq("id", id).select("id"));
  if (!rows.length) throw new ApiError("You can't remove this post.", "forbidden");
}

export async function pinPost(id: string, pin: boolean): Promise<void> {
  await run(sb().rpc("pin_post", { p_id: id, p_pin: pin }));
}

export async function likePost(id: string, like: boolean): Promise<void> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  if (like) {
    await run(sb().from("post_likes").upsert({ post_id: id, member_id: me.id }, { ignoreDuplicates: true }));
  } else {
    await run(sb().from("post_likes").delete().eq("post_id", id).eq("member_id", me.id));
  }
}

export async function markPostsSeen(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const me = await getCurrentMember();
  if (!me) return;
  await run(
    sb()
      .from("post_views")
      .upsert(ids.map((post_id) => ({ post_id, member_id: me.id })), { ignoreDuplicates: true }),
  );
}

export async function getComments(postId: string): Promise<PostComment[]> {
  const rows = await run<Row[]>(sb().rpc("post_comments_for", { p_post: postId }));
  return rows.map((r) => ({
    id: r.id,
    parentId: r.parent_id ?? null,
    memberId: r.member_id,
    fullName: r.full_name,
    label: r.label ?? "",
    photo: r.photo ?? null,
    body: r.body,
    createdAt: r.created_at,
    editedAt: r.edited_at ?? null,
  }));
}

export async function addComment(postId: string, body: string, parentId: string | null = null): Promise<void> {
  const t = body.trim();
  if (!t) throw new ApiError("Write a comment first.", "invalid");
  if (t.length > 500) throw new ApiError("Comments can be up to 500 letters.", "invalid");
  await run(sb().from("post_comments").insert({ post_id: postId, body: t, parent_id: parentId }));
}

export async function editComment(id: string, body: string): Promise<void> {
  const t = body.trim();
  if (!t) throw new ApiError("Write a comment first.", "invalid");
  const rows = await run<Row[]>(sb().from("post_comments").update({ body: t }).eq("id", id).select("id"));
  if (!rows.length) throw new ApiError("You can only edit your own comment.", "forbidden");
}

export async function deleteComment(id: string): Promise<void> {
  const rows = await run<Row[]>(sb().from("post_comments").delete().eq("id", id).select("id"));
  if (!rows.length) throw new ApiError("You can't remove this comment.", "forbidden");
}

export async function reportComment(id: string, reason: string): Promise<void> {
  await run(sb().rpc("report_comment", { p_comment: id, p_reason: reason }));
}

export async function getLikers(postId: string): Promise<PersonRef[]> {
  const rows = await run<Row[]>(sb().rpc("post_likers", { p_post: postId }));
  return rows.map((r) => ({ memberId: r.member_id, fullName: r.full_name }));
}

export async function getViewers(postId: string): Promise<PersonRef[]> {
  const rows = await run<Row[]>(sb().rpc("post_viewers", { p_post: postId }));
  return rows.map((r) => ({ memberId: r.member_id, fullName: r.full_name, at: r.seen_at }));
}

export async function getReportedComments(): Promise<ReportedComment[]> {
  const rows = await run<Row[]>(sb().rpc("reported_comments"));
  return rows.map((r) => ({
    commentId: r.comment_id,
    postId: r.post_id,
    authorName: r.author_name,
    body: r.body,
    reports: Number(r.reports),
    reasons: r.reasons ?? [],
  }));
}

export async function getUnreadNews(): Promise<number> {
  return Number((await run<number>(sb().rpc("news_unread"))) ?? 0);
}

export async function markNewsSeen(): Promise<void> {
  await run(sb().rpc("mark_news_seen"));
}

/* ------------------------------------------------------------------ */
/* Settings and notifications                                           */
/* ------------------------------------------------------------------ */

export async function getMySettings(): Promise<MySettings> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  const row = await run<Row | null>(
    sb().from("member_settings").select("birthday_post, notify").eq("member_id", me.id).maybeSingle(),
  );
  return {
    birthdayPost: row?.birthday_post ?? true,
    notify: { ...NOTIFY_DEFAULTS, ...((row?.notify as Record<string, boolean>) ?? {}) },
  };
}

export async function saveMySettings(patch: Partial<MySettings>): Promise<MySettings> {
  const me = await getCurrentMember();
  if (!me) throw new ApiError("Please sign in again.", "unauthenticated");
  const current = await getMySettings();
  const next: MySettings = {
    birthdayPost: patch.birthdayPost ?? current.birthdayPost,
    notify: { ...current.notify, ...(patch.notify ?? {}) },
  };
  await run(
    sb()
      .from("member_settings")
      .upsert(
        { member_id: me.id, birthday_post: next.birthdayPost, notify: next.notify, updated_at: new Date().toISOString() },
        { onConflict: "member_id" },
      ),
  );
  return next;
}

export async function savePushSubscription(sub: PushSubscriptionInput): Promise<void> {
  await run(sb().rpc("save_push_subscription", { p_endpoint: sub.endpoint, p_p256dh: sub.p256dh, p_auth: sub.auth }));
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  await run(sb().from("push_subscriptions").delete().eq("endpoint", endpoint));
}

export async function getPushPublicKey(): Promise<string | null> {
  return (await run<string | null>(sb().rpc("push_public_key"))) ?? null;
}
