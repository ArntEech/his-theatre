import { useId, useMemo, useState } from "react";
import { Check } from "lucide-react";
import { matchHall, searchHalls, type Hall } from "@/lib/halls";
import { cx } from "@/lib/cx";

/**
 * Hall of residence: type to search the University of Ghana halls (old names such as "TF" or
 * "Pent" find them too), or pick from the list. A hall that is not listed can be kept as typed.
 */
export function HallPicker({
  label = "Hall of residence",
  value,
  onChange,
  optional,
}: {
  label?: string;
  value: string;
  onChange: (hall: string) => void;
  optional?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const results = useMemo(() => searchHalls(query), [query]);
  const typed = query.trim();
  const exact = typed ? matchHall(typed) : null;

  function choose(hall: string) {
    onChange(hall);
    setQuery("");
    setOpen(false);
  }

  const groups = [...new Set(results.map((h) => h.group))];

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="px-1 text-subhead font-medium text-label-2">
        {label}
        {optional && <span className="font-normal text-label-3"> · Optional</span>}
      </label>
      {!open ? (
        <button
          id={id}
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-h-[2.875rem] w-full items-center justify-between rounded-[0.75rem] bg-cell px-4 py-2.5 text-left text-body shadow-[inset_0_0_0_0.5px_var(--separator)] active:opacity-70"
        >
          <span className={value ? "text-label" : "text-label-3"}>{value || "Choose your hall"}</span>
          <span className="text-subhead font-semibold text-tint-text">{value ? "Change" : "Choose"}</span>
        </button>
      ) : (
        <div className="rounded-[0.75rem] bg-cell p-2 shadow-[inset_0_0_0_0.5px_var(--separator)]">
          <input
            id={id}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type to search, e.g. Akuafo, TF, Pent"
            className="mb-2 min-h-11 w-full rounded-lg bg-fill px-3 text-body outline-none"
            autoComplete="off"
          />
          <div className="max-h-72 overflow-y-auto">
            {groups.map((g) => (
              <div key={g} className="mb-1">
                <p className="px-2 pt-1 pb-0.5 text-caption font-semibold tracking-wide text-label-2 uppercase">{g}</p>
                {results
                  .filter((h) => h.group === g)
                  .map((h: Hall) => (
                    <button
                      key={h.name}
                      type="button"
                      onClick={() => choose(h.name)}
                      className={cx(
                        "flex min-h-10 w-full items-center justify-between rounded-lg px-2 text-left text-body active:bg-fill",
                        value === h.name && "font-semibold",
                      )}
                    >
                      <span>{h.name}</span>
                      {value === h.name && <Check aria-hidden className="size-4 text-tint-text" strokeWidth={2.6} />}
                    </button>
                  ))}
              </div>
            ))}
            {typed && !exact && (
              <button
                type="button"
                onClick={() => choose(typed)}
                className="flex min-h-10 w-full items-center rounded-lg px-2 text-left text-body text-tint-text active:bg-fill"
              >
                Not listed? Use “{typed}”
              </button>
            )}
            {!results.length && !typed && <p className="px-2 py-2 text-footnote text-label-2">No halls.</p>}
          </div>
          <div className="mt-2 flex justify-end gap-2">
            {value && optional && (
              <button type="button" onClick={() => choose("")} className="min-h-9 px-3 text-subhead font-semibold text-label-2">
                Clear
              </button>
            )}
            <button type="button" onClick={() => setOpen(false)} className="min-h-9 px-3 text-subhead font-semibold text-tint-text">
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

