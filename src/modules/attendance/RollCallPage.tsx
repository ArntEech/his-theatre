import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { CalendarPlus, Check, CloudOff } from "lucide-react";
import { decideExcuse, markAttendance } from "@/data/api";
import {
  useApiMutation,
  useAttendanceAccess,
  useCurrentSemester,
  useRehearsals,
  useRollCall,
} from "@/data/queries";
import type { AttendanceAccess, AttendanceStatus, Rehearsal } from "@/data/community";
import { PageHeader } from "@/components/PageHeader";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/Button";
import { SearchField, SelectField } from "@/components/Field";
import { ListItem, ListRow, ListSection } from "@/components/List";
import { useFlash } from "@/components/Flash";
import { ContentUnavailable, ErrorNotice, InlineError, LoadingBlock } from "@/components/States";
import { addDays, formatDay } from "@/lib/dates";
import { markDeadline, nextStatus } from "@/lib/attendance";
import { enqueue, pendingFor } from "@/lib/attendanceQueue";
import { isOnline, useOnlineStatus } from "@/lib/online";
import { cx } from "@/lib/cx";
import { StatusPill } from "./AttendanceBits";
import { AddRehearsalSheet, RehearsalActionSheet } from "./RehearsalSheets";

/** "all", or one drive's name. */
type Filter = string;

export function RollCallPage() {
  const semester = useCurrentSemester();
  const s = semester.data;
  const access = useAttendanceAccess();
  const rehearsals = useRehearsals(s?.id);
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [acting, setActing] = useState<Rehearsal | null>(null);
  const t = s?.today ?? "";
  const acc = access.data;

  // Rehearsals up to today that are still open to this person: drive heads 3 days after,
  // officers and cover 7, the Director until the semester closes; older ones during the catch-up.
  const markable = useMemo(() => {
    if (!acc || !rehearsals.data) return [];
    return rehearsals.data.filter((r) => {
      if (r.isCancelled || r.heldOn > t) return false;
      if (r.drive && !acc.coversAll && !acc.ledDrives.includes(r.drive)) return false;
      const d = markDeadline(r.heldOn, acc);
      return !d || t <= d;
    });
  }, [acc, rehearsals.data, t]);

  const relevant = (r: Rehearsal) => !r.drive || acc?.coversAll || acc?.ledDrives.includes(r.drive);
  const fallback =
    markable.filter((r) => r.heldOn === t).find((r) => r.drive && acc?.ledDrives.includes(r.drive)) ??
    markable.filter((r) => r.heldOn === t).find(relevant) ??
    markable.at(-1);
  const selectedId = params.get("r") ?? fallback?.id;
  const selected = rehearsals.data?.find((r) => r.id === selectedId);
  const upcoming = (rehearsals.data ?? []).filter((r) => r.heldOn >= t && r.heldOn <= addDays(t, 21) && relevant(r));

  return (
    <>
      <PageHeader
        title="Take Attendance"
        back={{ to: "/attendance", label: "Attendance" }}
        action={
          acc?.canTake && (acc.isOfficer || acc.ledDrives.length > 0) ? (
            <button
              type="button"
              aria-label="Add a rehearsal"
              onClick={() => setAdding(true)}
              className="inline-flex size-10 items-center justify-center rounded-full text-tint-text active:bg-fill"
            >
              <CalendarPlus className="size-[1.35rem]" strokeWidth={2.2} />
            </button>
          ) : undefined
        }
      />
      {(semester.isPending || access.isPending || rehearsals.isPending) && <LoadingBlock lines={6} />}
      {rehearsals.isError && <ErrorNotice error={rehearsals.error} onRetry={() => rehearsals.refetch()} />}
      {acc && !acc.canTake && (
        <ContentUnavailable title="Not for You" description="Drive heads take attendance, and the people covering for them." />
      )}

      {acc?.canTake && rehearsals.data && (
        <>
          {markable.length > 1 && (
            <div className="mb-4">
              <SelectField
                label="Rehearsal"
                value={selectedId ?? ""}
                onChange={(e) => setParams({ r: e.target.value }, { replace: true })}
              >
                {[...markable].reverse().map((r) => (
                  <option key={r.id} value={r.id}>
                    {formatDay(r.heldOn)}
                    {r.drive ? ` · ${r.drive}` : ""}
                    {r.title ? ` · ${r.title}` : ""}
                    {deadlineNote(r, acc, t)}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
          {selected && markable.some((r) => r.id === selected.id) ? (
            <>
              {deadlineNote(selected, acc, t) && (
                <p className="mb-3 px-1 text-footnote text-label-2">
                  Open{deadlineNote(selected, acc, t)}. Drive heads have {acc.rules.headDays} days after a rehearsal, and
                  officers and cover {acc.rules.officerDays}; rehearsals before the app started stay open until{" "}
                  {acc.rules.catchUpUntil ? formatDay(acc.rules.catchUpUntil) : "the catch-up date"}.
                </p>
              )}
              {acc.coversAll && selected.heldOn < t && (
                <button
                  type="button"
                  onClick={() => setActing(selected)}
                  className="mb-3 px-1 text-left text-footnote font-semibold text-tint-text active:opacity-60"
                >
                  No meeting that day? Mark it as no rehearsal
                </button>
              )}
              <Roll key={selected.id} rehearsal={selected} coversAll={acc.coversAll} ledDrives={acc.ledDrives} />
            </>
          ) : (
            <ContentUnavailable
              title="Nothing to Mark"
              description={`Rehearsals appear here on the day and stay open ${acc.coversAll ? acc.rules.officerDays : acc.rules.headDays} days after.`}
            />
          )}

          <ListSection header="Coming Up" footer="Tap a rehearsal to cancel it. Officers and cover cancel any; drive heads their own drive's extra rehearsals.">
            {upcoming.map((r) => (
              <ListRow
                key={r.id}
                title={formatDay(r.heldOn)}
                subtitle={[r.title || (r.kind === "extra" ? "Extra rehearsal" : "Rehearsal"), r.drive ?? "Everyone", r.startsAt]
                  .filter(Boolean)
                  .join(" · ")}
                trailing={r.isCancelled ? "Cancelled" : undefined}
                onClick={() => setActing(r)}
              />
            ))}
            {upcoming.length === 0 && (
              <ListItem>
                <p className="text-center text-subhead text-label-2">Nothing in the next three weeks.</p>
              </ListItem>
            )}
          </ListSection>

          <AddRehearsalSheet
            open={adding}
            onClose={() => setAdding(false)}
            today={t}
            drives={acc.isOfficer ? [...new Set([...acc.myDrives, ...acc.ledDrives, ...driveNames(rehearsals.data)])].sort() : acc.ledDrives}
            isOfficer={acc.isOfficer}
          />
          <RehearsalActionSheet
            rehearsal={acting}
            onClose={() => setActing(null)}
            today={t}
            canChange={Boolean(
              acting &&
                (acc.coversAll ||
                  (acting.kind === "extra" && acting.drive && acc.ledDrives.includes(acting.drive) && acting.heldOn >= t)),
            )}
          />
        </>
      )}
    </>
  );
}

/** " · until Sun 29 Nov" or " · until today" (nothing for the Director). */
function deadlineNote(r: Rehearsal, acc: AttendanceAccess, today: string): string {
  const d = markDeadline(r.heldOn, acc);
  if (!d) return "";
  return d === today ? " · last day today" : ` · until ${formatDay(d)}`;
}

function driveNames(rs: Rehearsal[]) {
  return rs.map((r) => r.drive).filter((d): d is string => Boolean(d));
}

function Roll({ rehearsal, coversAll, ledDrives }: { rehearsal: Rehearsal; coversAll: boolean; ledDrives: string[] }) {
  const roll = useRollCall(rehearsal.id);
  const save = useApiMutation(markAttendance);
  const decide = useApiMutation(decideExcuse);
  const flash = useFlash();
  const online = useOnlineStatus();
  const [draft, setDraft] = useState<Map<string, AttendanceStatus | null>>(
    () => new Map(pendingFor(rehearsal.id).map((m) => [m.memberId, m.status])),
  );
  // Drive heads get only their own drive from the server; cover gets everyone and can narrow
  // the list to one drive. A head who also covers starts on their own drive.
  const [filter, setFilter] = useState<Filter>(coversAll && ledDrives.length === 1 && !rehearsal.drive ? ledDrives[0] : "all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (filter !== "all" && roll.data && !roll.data.some((r) => r.drives.includes(filter))) setFilter("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roll.data]);

  if (roll.isPending) return <LoadingBlock lines={6} />;
  if (roll.isError) return <ErrorNotice error={roll.error} onRetry={() => roll.refetch()} />;

  const people = roll.data ?? [];
  const driveChips = rehearsal.drive
    ? []
    : [...new Set(people.flatMap((p) => p.drives))].sort((a, b) => a.localeCompare(b));
  const statusOf = (id: string, server: AttendanceStatus | null) => (draft.has(id) ? draft.get(id)! : server);
  const q = query.trim().toLowerCase();
  const shown = people.filter(
    (p) =>
      (filter === "all" || p.drives.includes(filter)) &&
      (!q || p.fullName.toLowerCase().includes(q) || p.memberCode.toLowerCase().includes(q)),
  );
  const counts = { present: 0, excused: 0, absent: 0, none: 0 };
  for (const p of people) {
    const st = statusOf(p.memberId, p.status);
    counts[st ?? "none"] += 1;
  }
  const changes = people
    .filter((p) => draft.has(p.memberId) && draft.get(p.memberId) !== p.status)
    .map((p) => ({ memberId: p.memberId, status: draft.get(p.memberId) ?? null }));

  function tap(id: string, server: AttendanceStatus | null) {
    setDraft((d) => new Map(d).set(id, nextStatus(statusOf(id, server))));
  }
  function restAbsent() {
    setDraft((d) => {
      const n = new Map(d);
      for (const p of shown) if (!statusOf(p.memberId, p.status)) n.set(p.memberId, "absent");
      return n;
    });
  }
  function submit() {
    if (!changes.length) return;
    if (!isOnline()) {
      enqueue({ rehearsalId: rehearsal.id, label: formatDay(rehearsal.heldOn), marks: changes, savedAt: new Date().toISOString() });
      flash("Saved on this phone. It'll be sent as soon as you're back online.", "info");
      return;
    }
    save.mutate([rehearsal.id, changes], {
      onSuccess: (r) => {
        setDraft(new Map());
        flash(
          `Saved: ${r.present} present, ${r.absent} absent, ${r.excused} with excuse.` +
            (r.skipped ? ` ${r.skipped} from other drives weren't saved.` : ""),
          r.skipped ? "info" : "success",
        );
      },
    });
  }

  return (
    <>
      {driveChips.length > 1 && (
        <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0">
          {["all", ...driveChips].map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={cx(
                "min-h-9 shrink-0 rounded-full px-3.5 text-subhead font-semibold",
                filter === f ? "bg-tint text-on-tint" : "bg-fill text-label",
              )}
            >
              {f === "all" ? (coversAll ? "Everyone" : "All My Drives") : f}
            </button>
          ))}
        </div>
      )}
      <div className="mb-3">
        <SearchField value={query} onChange={setQuery} placeholder="Search by name or ID" label="Search the roll" />
      </div>
      <p className="mb-2 px-1 text-footnote text-label-2">
        Tap a name to mark: Present → Absent → Absent with excuse → clear.{" "}
        {coversAll
          ? "You can mark everyone. Each person has one mark, under their main drive."
          : `This list is the members whose main drive is ${ledDrives.length === 1 ? ledDrives[0] : "one you lead"}.`}
      </p>

      <ListSection
        header={formatDay(rehearsal.heldOn)}
        aside={<span className="text-subhead text-label-2 tnum">{shown.length}</span>}
      >
        {shown.map((p) => {
          const st = statusOf(p.memberId, p.status);
          const pendingExcuse = p.excuse?.status === "pending";
          return (
            <li key={p.memberId} className="list-row">
              <button
                type="button"
                onClick={() => tap(p.memberId, p.status)}
                className="flex w-full items-center gap-3 pl-4 text-left active:bg-highlight"
              >
                <Avatar name={p.fullName} size="sm" />
                <span className="row-content flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-4">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body">{p.fullName}</span>
                    <span className="block truncate text-footnote text-label-2">
                      {p.memberCode} · {p.drives.join(", ") || "No drive"}
                    </span>
                    {p.excuse && (
                      <span className="block text-footnote text-ahead-text">
                        Excuse ({p.excuse.status}): {p.excuse.reason}
                      </span>
                    )}
                    {p.markedByName && !draft.has(p.memberId) && (
                      <span className="block text-caption text-label-3">Marked by {p.markedByName}</span>
                    )}
                  </span>
                  <StatusPill status={st} className={draft.has(p.memberId) && st !== p.status ? "ring-2 ring-tint" : undefined} />
                </span>
              </button>
              {pendingExcuse && (
                <div className="flex gap-2 px-4 pb-3 pl-[3.75rem]">
                  <Button
                    size="small"
                    variant="tinted"
                    loading={decide.isPending}
                    onClick={() => decide.mutate([rehearsal.id, p.memberId, true])}
                  >
                    Approve
                  </Button>
                  <Button
                    size="small"
                    variant="gray"
                    loading={decide.isPending}
                    onClick={() => decide.mutate([rehearsal.id, p.memberId, false])}
                  >
                    Decline
                  </Button>
                </div>
              )}
            </li>
          );
        })}
        {shown.length === 0 && (
          <ListItem>
            <p className="text-center text-subhead text-label-2">
              {people.length ? "No one matches." : "No one in your drive is on the roll for this rehearsal."}
            </p>
          </ListItem>
        )}
      </ListSection>

      <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 mb-8 rounded-[1rem] bg-cell/95 p-3 shadow-[var(--shadow)] backdrop-blur md:bottom-4">
        <p className="mb-2 text-center text-footnote text-label-2 tnum">
          {counts.present} present · {counts.absent} absent · {counts.excused} with excuse · {counts.none} not marked
        </p>
        <InlineError error={save.error ?? decide.error} />
        <div className="flex gap-2">
          <Button variant="gray" size="medium" className="flex-1" onClick={restAbsent} disabled={!shown.some((p) => !statusOf(p.memberId, p.status))}>
            Rest Absent
          </Button>
          <Button
            size="medium"
            className="flex-1"
            loading={save.isPending}
            disabled={!changes.length}
            onClick={submit}
            icon={online ? <Check aria-hidden className="size-5" /> : <CloudOff aria-hidden className="size-5" />}
          >
            {online ? `Save${changes.length ? ` (${changes.length})` : ""}` : "Save on Phone"}
          </Button>
        </div>
      </div>
    </>
  );
}
