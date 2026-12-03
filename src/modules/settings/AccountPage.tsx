import { useEffect, useRef, useState, type FormEvent } from "react";
import { Camera, Check } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { setMyPhoto, updateMyProfile } from "@/data/api";
import { keys, useApiMutation, useCurrentMember, useMemberPhotos } from "@/data/queries";
import type { Member } from "@/data/types";
import { PageHeader } from "@/components/PageHeader";
import { ListSection, ValueRow } from "@/components/List";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/Button";
import { SelectField, TextField } from "@/components/Field";
import { InlineError } from "@/components/States";
import { useFlash } from "@/components/Flash";
import { DRIVES } from "@/lib/drives";
import { drivesOf } from "@/lib/attendance";
import { formatBirthday, parseBirthday } from "@/lib/profile";
import { roleLabel } from "@/lib/roles";
import { squarePhoto } from "@/lib/photo";
import { cx } from "@/lib/cx";

const LEVELS = ["100", "200", "300", "400", "500", "600"];
const EXPERIENCE = ["None yet", "Some (church/school)", "Experienced"];

/** Settings → Account: the details a member keeps up to date themselves. */
export function AccountPage() {
  const { data: me } = useCurrentMember();
  if (!me) return null;
  return (
    <>
      <PageHeader title="Account" back={{ to: "/settings", label: "Settings" }} />
      <PhotoPicker me={me} />
      <ListSection
        header="Set by the Officers"
        footer="Something wrong here? Ask the Financial Secretary to change it."
      >
        <ValueRow label="Name" value={me.fullName} />
        <ValueRow label="Member ID" value={me.memberCode} />
        <ValueRow label="Dues category" value={me.category === "executive" ? "Executive" : "Member"} />
        {me.portfolio.trim() && <ValueRow label="Portfolio" value={me.portfolio} />}
      </ListSection>
      <DetailsForm key={me.id} me={me} />
    </>
  );
}

function PhotoPicker({ me }: { me: Member }) {
  const { data: photos } = useMemberPhotos();
  const flash = useFlash();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useApiMutation(setMyPhoto);
  const photo = photos?.[me.id];

  async function choose(file: File | undefined) {
    setProblem(null);
    if (!file) return;
    try {
      const image = await squarePhoto(file);
      save.mutate([image], { onSuccess: () => flash("Profile picture updated.", "success") });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That photo couldn't be used.");
    } finally {
      if (input.current) input.current.value = "";
    }
  }

  return (
    <section className="mb-8 flex flex-col items-center text-center">
      <button
        type="button"
        onClick={() => input.current?.click()}
        aria-label={photo ? "Change profile picture" : "Add a profile picture"}
        className="relative rounded-full transition-opacity active:opacity-70"
      >
        <Avatar name={me.fullName} size="xl" photo={photo} />
        <span className="absolute right-0 bottom-0 inline-flex size-8 items-center justify-center rounded-full bg-tint text-on-tint ring-[3px] ring-[var(--grouped)]">
          <Camera aria-hidden className="size-[1.05rem]" strokeWidth={2.3} />
        </span>
      </button>
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => choose(e.target.files?.[0])} />
      <p className="mt-3 text-title2 font-bold">{me.fullName}</p>
      <p className="text-subhead text-label-2">
        {roleLabel(me)} · {me.memberCode}
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={save.isPending}
          className="min-h-9 rounded-full bg-fill px-4 text-subhead font-semibold text-tint-text active:opacity-60"
        >
          {save.isPending ? "Saving…" : photo ? "Change Photo" : "Add Photo"}
        </button>
        {photo && (
          <button
            type="button"
            onClick={() => save.mutate([null], { onSuccess: () => flash("Profile picture removed.") })}
            disabled={save.isPending}
            className="min-h-9 rounded-full bg-fill px-4 text-subhead font-semibold text-destructive active:opacity-60"
          >
            Remove
          </button>
        )}
      </div>
      {(problem || save.error) && (
        <div className="mt-3 w-full max-w-[22rem]">
          {problem ? <p className="text-footnote text-destructive">{problem}</p> : <InlineError error={save.error} />}
        </div>
      )}
    </section>
  );
}

function DetailsForm({ me }: { me: Member }) {
  const flash = useFlash();
  const queryClient = useQueryClient();
  const save = useApiMutation(updateMyProfile);
  const p = me.profile;
  const choices = [...new Set([...DRIVES, me.drive.trim()].filter(Boolean))];

  const initial = () => ({
    drive: me.drive.trim(),
    others: drivesOf("", p.driveInterests).filter((d) => d !== me.drive.trim()),
    phone: me.phone,
    birthday: formatBirthday(p),
    level: p.level ? String(p.level) : "",
    course: p.course,
    hall: p.hall,
    experience: p.experience,
    experienceNotes: p.experienceNotes,
  });
  const [form, setForm] = useState(initial);
  const [formError, setFormError] = useState<string | null>(null);
  useEffect(() => setForm(initial()), [me]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof ReturnType<typeof initial>>(k: K, v: ReturnType<typeof initial>[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  const dirty = JSON.stringify(form) !== JSON.stringify(initial());
  const driveChanged = form.drive !== me.drive.trim();

  function toggleOther(d: string) {
    set("others", form.others.includes(d) ? form.others.filter((x) => x !== d) : [...form.others, d]);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const day = form.birthday.trim() ? parseBirthday(form.birthday) : null;
    if (form.birthday.trim() && !day) {
      setFormError("Write your birthday like 12 April.");
      return;
    }
    setFormError(null);
    save.mutate(
      [
        {
          drive: form.drive,
          driveInterests: form.others.filter((d) => d !== form.drive),
          phone: form.phone,
          birthDay: day?.birthDay ?? null,
          birthMonth: day?.birthMonth ?? null,
          level: form.level ? Number(form.level) : null,
          course: form.course,
          hall: form.hall,
          experience: form.experience,
          experienceNotes: form.experienceNotes,
        },
      ],
      {
        onSuccess: (member) => {
          queryClient.setQueryData(keys.me, member);
          flash(driveChanged ? `Saved. You're now on the ${member.drive} roll call.` : "Details saved.", "success");
        },
      },
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="px-1 text-footnote font-semibold tracking-wide text-label-2 uppercase">Your Drives</p>
      <SelectField
        label="Main drive"
        hint="Your attendance is taken by this drive's head."
        value={form.drive}
        onChange={(e) => set("drive", e.target.value)}
      >
        {!form.drive && <option value="">Choose your drive</option>}
        {choices.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </SelectField>
      {driveChanged && me.drive.trim() && (
        <p className="-mt-2 px-1 text-footnote text-label-2">
          When you save, you move from {me.drive.trim()} to {form.drive}. Both drive heads are told, and marks you
          already have stay as they are.
        </p>
      )}
      <fieldset>
        <legend className="mb-2 px-1 text-subhead font-semibold">
          Other drives you're interested in <span className="font-normal text-label-2">(optional)</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {choices
            .filter((d) => d !== form.drive)
            .map((d) => {
              const on = form.others.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleOther(d)}
                  className={cx(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-subhead font-semibold",
                    on ? "bg-tint text-on-tint" : "bg-fill text-label",
                  )}
                >
                  {on && <Check aria-hidden className="size-4" strokeWidth={2.6} />}
                  {d}
                </button>
              );
            })}
        </div>
        <p className="mt-2 px-1 text-footnote text-label-2">You see their News posts. They don't change who marks you.</p>
      </fieldset>

      <p className="mt-4 px-1 text-footnote font-semibold tracking-wide text-label-2 uppercase">About You</p>
      <TextField
        label="Phone"
        type="tel"
        inputMode="tel"
        placeholder="0241234567"
        value={form.phone}
        onChange={(e) => set("phone", e.target.value)}
      />
      <TextField
        label="Birthday"
        optional
        placeholder="12 April"
        hint="Day and month only. Used for your birthday post on News."
        value={form.birthday}
        onChange={(e) => set("birthday", e.target.value)}
      />
      <SelectField label="Level" optional value={form.level} onChange={(e) => set("level", e.target.value)}>
        <option value="">Not given</option>
        {[...new Set([...LEVELS, form.level].filter(Boolean))].map((l) => (
          <option key={l} value={l}>
            Level {l}
          </option>
        ))}
      </SelectField>
      <TextField label="Course" optional maxLength={120} value={form.course} onChange={(e) => set("course", e.target.value)} />
      <TextField
        label="Hall of residence"
        optional
        maxLength={120}
        value={form.hall}
        onChange={(e) => set("hall", e.target.value)}
      />
      <SelectField label="Acting experience" optional value={form.experience} onChange={(e) => set("experience", e.target.value)}>
        <option value="">Not given</option>
        {[...new Set([...EXPERIENCE, form.experience].filter(Boolean))].map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Experience details"
        optional
        maxLength={500}
        value={form.experienceNotes}
        onChange={(e) => set("experienceNotes", e.target.value)}
      />
      {formError && <p className="px-1 text-footnote text-destructive">{formError}</p>}
      <InlineError error={save.error} />
      <Button type="submit" block loading={save.isPending} disabled={!dirty || !form.drive} className="mt-2">
        Save
      </Button>
      <p className="px-1 pb-4 text-center text-footnote text-label-2">
        Only you and the officers see these details. Your drive heads see your name and main drive.
      </p>
    </form>
  );
}
