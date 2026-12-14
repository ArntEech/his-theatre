import { useState } from "react";
import { CalendarCheck } from "lucide-react";
import { updateMember } from "@/data/api";
import { useApiMutation, useCurrentSemester, useOfficerRecords } from "@/data/queries";
import { PageHeader } from "@/components/PageHeader";
import { ListItem, ListSection } from "@/components/List";
import { MemberAvatar } from "@/components/Avatar";
import { ContentUnavailable, ErrorNotice, InlineError, LoadingBlock } from "@/components/States";
import { useFlash } from "@/components/Flash";
import { waitingForStartWeek } from "@/lib/startWeeks";
import { formatDay } from "@/lib/dates";
import type { Member, SemesterWeek } from "@/data/types";

/**
 * Members whose dues and attendance haven't started: new records are parked on the semester's
 * last week until an officer picks the week the person really started coming.
 */
export function StartWeeksPage() {
  const semester = useCurrentSemester();
  const records = useOfficerRecords();
  const s = semester.data;
  const list = records.data && s ? waitingForStartWeek(records.data.snapshot, s.id) : [];

  return (
    <>
      <PageHeader back={{ to: "/admin/members", label: "Members" }} title="Needs a Start Week" />
      {semester.isPending || records.isPending ? (
        <LoadingBlock />
      ) : records.error ? (
        <ErrorNotice error={records.error} onRetry={() => records.refetch()} />
      ) : !s || list.length === 0 ? (
        <ContentUnavailable
          icon={<CalendarCheck aria-hidden className="size-10" />}
          title="Everyone Has a Start Week"
          description="Every member's dues and attendance count from a real week."
        />
      ) : (
        <ListSection
          header={`${list.length} waiting`}
          footer="Pick the week each person started coming, then Save. Dues count from that week, and they appear on the roll call for rehearsals from then on. Drive heads can mark the last 7 days; older rehearsals need the Director."
        >
          {list.map(({ member }) => (
            <Row key={member.id} member={member} weeks={s.weeks} />
          ))}
        </ListSection>
      )}
    </>
  );
}

function Row({ member, weeks }: { member: Member; weeks: SemesterWeek[] }) {
  const [week, setWeek] = useState("");
  const save = useApiMutation(updateMember);
  const flash = useFlash();
  return (
    <ListItem>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <MemberAvatar memberId={member.id} name={member.fullName} size="sm" />
          <span className="min-w-0">
            <span className="block truncate font-semibold">{member.fullName}</span>
            <span className="text-footnote text-label-2">
              {member.memberCode} · {member.drive}
            </span>
          </span>
        </div>
        <div className="flex gap-2">
          <select
            aria-label={`Start week for ${member.fullName}`}
            value={week}
            onChange={(e) => setWeek(e.target.value)}
            className="min-h-10 min-w-0 flex-1 rounded-[0.75rem] bg-fill px-3 text-body"
          >
            <option value="">Choose the week they started</option>
            {weeks.map((w) => (
              <option key={w.id} value={w.weekNo}>
                Week {w.weekNo} · {formatDay(w.weekStart)}
                {w.label ? ` · ${w.label}` : ""}
                {w.counts ? "" : " · No dues"}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!week || save.isPending}
            onClick={() =>
              save.mutate([member.id, { startWeekNo: Number(week) }], {
                onSuccess: () => flash(`${member.fullName}: dues start from week ${week}.`, "success"),
              })
            }
            className="min-h-10 rounded-[0.75rem] bg-tint px-4 text-subhead font-semibold text-on-tint active:opacity-70 disabled:opacity-40"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
        <InlineError error={save.error} />
      </div>
    </ListItem>
  );
}
