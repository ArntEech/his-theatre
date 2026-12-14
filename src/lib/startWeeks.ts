import type { Snapshot } from "@/data/derive";
import type { Member, SemesterWeek } from "@/data/types";

/**
 * Members waiting for a real dues start: their start week is still the semester's last week,
 * where new records are parked until officers know when the person began.
 */
export function waitingForStartWeek(s: Snapshot, semesterId: string): { member: Member; startWeekNo: number }[] {
  const weeks: SemesterWeek[] = s.weeks.filter((w) => w.semesterId === semesterId);
  if (!weeks.length) return [];
  const last = Math.max(...weeks.map((w) => w.weekNo));
  return s.memberSemesters
    .filter((x) => x.semesterId === semesterId && x.startWeekNo === last)
    .map((x) => ({ member: s.members.find((m) => m.id === x.memberId), startWeekNo: x.startWeekNo }))
    .filter((x): x is { member: Member; startWeekNo: number } => Boolean(x.member?.isActive))
    .sort((a, b) => a.member.fullName.localeCompare(b.member.fullName));
}
