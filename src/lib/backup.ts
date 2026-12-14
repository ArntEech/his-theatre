/**
 * The officers' backup: the group's records as CSV files in one .zip, readable in Excel or
 * Google Sheets. Built from the same records the app shows, so both data sources agree.
 */
import type { Snapshot } from "@/data/derive";
import type { AttendanceExportRow } from "@/data/types";
import { toCsv } from "@/lib/csv";
import { levelLabel } from "@/lib/profile";
import { zipFiles } from "@/lib/zip";

const cedis = (p: number) => (p / 100).toFixed(2);

export function backupFiles(s: Snapshot, attendance: AttendanceExportRow[]): { name: string; text: string }[] {
  const name = (id: string) => s.members.find((m) => m.id === id)?.fullName ?? "";
  const code = (id: string) => s.members.find((m) => m.id === id)?.memberCode ?? "";
  const semester = (id: string) => s.semesters.find((x) => x.id === id)?.name ?? "";
  const members = [...s.members].sort((a, b) => a.memberCode.localeCompare(b.memberCode));
  return [
    {
      name: "members.csv",
      text: toCsv([
        ["Member ID", "Full name", "Phone", "Main drive", "Other drives", "Category", "Portfolio", "Position", "Status",
          "Signed in", "Birthday", "Level", "Course", "Hall", "Joined as", "Experience", "Experience details"],
        ...members.map((m) => [
          m.memberCode, m.fullName, m.phone, m.drive, m.profile.driveInterests, m.category, m.portfolio, m.position ?? "",
          m.isActive ? "Active" : `Left ${m.leftOn ?? ""}`.trim(), m.isActivated ? "Yes" : "No",
          m.profile.birthDay && m.profile.birthMonth ? `${m.profile.birthDay}/${m.profile.birthMonth}` : "",
          levelLabel(m.profile.level), m.profile.course, m.profile.hall, m.profile.joinedAs ?? "",
          m.profile.experience, m.profile.experienceNotes,
        ]),
      ]),
    },
    {
      name: "dues-start-weeks.csv",
      text: toCsv([
        ["Semester", "Member ID", "Full name", "Category", "Dues start week"],
        ...s.memberSemesters.map((x) => [semester(x.semesterId), code(x.memberId), name(x.memberId), x.category, String(x.startWeekNo)]),
      ]),
    },
    {
      name: "payments.csv",
      text: toCsv([
        ["Receipt", "Semester", "Member ID", "Full name", "Amount (GH₵)", "Method", "MoMo reference", "Paid on", "Note", "Reverses", "Recorded by", "Recorded at"],
        ...s.payments.map((p) => [
          p.receiptNo, semester(p.semesterId), code(p.memberId), name(p.memberId), cedis(p.amount), p.method, p.momoReference ?? "",
          p.paidOn, p.note ?? "", p.reversesPaymentId ? s.payments.find((x) => x.id === p.reversesPaymentId)?.receiptNo ?? "" : "",
          name(p.recordedBy), p.createdAt,
        ]),
      ]),
    },
    {
      name: "adjustments.csv",
      text: toCsv([
        ["Semester", "Member ID", "Full name", "Amount (GH₵)", "Reason", "Recorded by", "Recorded at"],
        ...s.adjustments.map((a) => [semester(a.semesterId), code(a.memberId), name(a.memberId), cedis(a.amount), a.reason, name(a.recordedBy), a.createdAt]),
      ]),
    },
    {
      name: "expenses.csv",
      text: toCsv([
        ["Ref", "Date", "Description", "Category", "Amount (GH₵)", "Paid by", "Approved by", "Receipt ref", "Recorded by", "Recorded at"],
        ...s.expenses.map((e) => [e.ref, e.date, e.description, e.category, cedis(e.amount), e.paidBy, e.approvedBy, e.receiptRef ?? "", name(e.recordedBy), e.createdAt]),
      ]),
    },
    {
      name: "other-income.csv",
      text: toCsv([
        ["Ref", "Date", "Source", "Description", "Amount (GH₵)", "Method", "Recorded by", "Recorded at"],
        ...s.income.map((i) => [i.ref, i.date, i.source, i.description, cedis(i.amount), i.method, name(i.recordedBy), i.createdAt]),
      ]),
    },
    {
      name: "attendance.csv",
      text: toCsv([
        ["Rehearsal date", "Rehearsal", "No rehearsal", "Member ID", "Full name", "Main drive", "Mark", "Marked by", "Marked at"],
        ...attendance.map((a) => [
          a.heldOn, a.title, a.cancelled ? "Yes" : "", code(a.memberId), name(a.memberId),
          s.members.find((m) => m.id === a.memberId)?.drive ?? "",
          a.status === "excused" ? "Absent with excuse" : a.status === "present" ? "Present" : a.status === "absent" ? "Absent" : a.status,
          a.markedByName, a.markedAt,
        ]),
      ]),
    },
  ];
}

export function backupZip(s: Snapshot, attendance: AttendanceExportRow[]): Uint8Array {
  return zipFiles(backupFiles(s, attendance));
}
