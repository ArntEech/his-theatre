import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Bell, X } from "lucide-react";
import { pushState, turnOnPush, type PushState } from "@/lib/push";
import { useFlash } from "@/components/Flash";

/** After "Not now", the card stays away this long on this device. */
const SNOOZE_DAYS = 14;
const KEY = "his.notify-prompt-snoozed";

function snoozed(): boolean {
  try {
    const at = Number(localStorage.getItem(KEY) ?? 0);
    return at > 0 && Date.now() - at < SNOOZE_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

function snooze() {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Private browsing: the card simply comes back next time.
  }
}

/**
 * Home card asking for phone notifications (dues reminders, News, attendance) on devices that
 * can show them but haven't been turned on. On an iPhone it first points to Add to Home Screen.
 */
export function NotifyPrompt() {
  const flash = useFlash();
  const [state, setState] = useState<PushState | null>(null);
  const [hidden, setHidden] = useState(snoozed);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hidden) void pushState().then(setState).catch(() => setState("unsupported"));
  }, [hidden]);

  if (hidden || (state !== "off" && state !== "needs-install")) return null;

  async function turnOn() {
    setBusy(true);
    try {
      const next = await turnOnPush();
      setState(next);
      if (next === "on") flash("Notifications are on.", "success");
      else if (next === "denied") flash("Notifications were blocked. You can allow them in your browser's site settings.");
    } catch (e) {
      flash(e instanceof Error ? e.message : "Notifications couldn't be turned on.");
    } finally {
      setBusy(false);
    }
  }

  function notNow() {
    snooze();
    setHidden(true);
  }

  return (
    <div className="mb-4 flex items-start gap-3 rounded-[0.9rem] bg-tint/15 p-4 ring-[0.5px] ring-tint/40">
      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-tint text-on-tint">
        <Bell aria-hidden className="size-5" strokeWidth={2.3} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-headline font-semibold">Turn On Notifications</p>
        <p className="text-subhead text-label-2">
          {state === "needs-install"
            ? "On iPhone, add His Theatre to your Home Screen first (Share → Add to Home Screen), then open it from there."
            : "Get dues reminders, News and attendance updates as a banner on your phone."}
        </p>
        <div className="mt-3 flex gap-2">
          {state === "off" ? (
            <button
              type="button"
              onClick={turnOn}
              disabled={busy}
              className="min-h-9 rounded-full bg-tint px-4 text-subhead font-semibold text-on-tint active:opacity-70 disabled:opacity-50"
            >
              {busy ? "Turning on…" : "Turn On"}
            </button>
          ) : (
            <Link
              to="/settings/notifications"
              className="inline-flex min-h-9 items-center rounded-full bg-tint px-4 text-subhead font-semibold text-on-tint active:opacity-70"
            >
              Show Me How
            </Link>
          )}
          <button
            type="button"
            onClick={notNow}
            className="min-h-9 rounded-full bg-fill px-4 text-subhead font-semibold text-label active:opacity-70"
          >
            Not Now
          </button>
        </div>
      </div>
      <button type="button" onClick={notNow} aria-label="Close" className="-mt-1 -mr-1 p-1 text-label-3 active:opacity-60">
        <X aria-hidden className="size-5" />
      </button>
    </div>
  );
}
