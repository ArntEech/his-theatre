/**
 * University of Ghana halls of residence, as offered in the hall pick list.
 * `also` holds older names and short forms people type ("TF", "Pent"), so a search finds the hall.
 * A member may still type a hall that is not listed (a private hostel, say).
 */
export interface Hall {
  name: string;
  group: "Traditional halls" | "UGEL halls" | "Other halls" | "Not in a hall";
  also?: string[];
}

export const HALLS: Hall[] = [
  { name: "Legon Hall", group: "Traditional halls" },
  { name: "Legon Hall Annex", group: "Traditional halls", also: ["Legon annex"] },
  { name: "Akuafo Hall", group: "Traditional halls" },
  { name: "Akuafo Hall Annex", group: "Traditional halls", also: ["Akuafo annex"] },
  { name: "Commonwealth Hall", group: "Traditional halls", also: ["Vandal", "Vandals"] },
  { name: "Volta Hall", group: "Traditional halls" },
  { name: "Mensah Sarbah Hall", group: "Traditional halls", also: ["Sarbah"] },
  { name: "Mensah Sarbah Annex", group: "Traditional halls", also: ["Sarbah annex"] },
  { name: "Dr. Hilla Limann Hall", group: "UGEL halls", also: ["Hilla Limann Hall", "Limann"] },
  { name: "Alexander Adum Kwapong Hall", group: "UGEL halls", also: ["Alexander Kwapong Hall", "Kwapong"] },
  { name: "Elizabeth Frances B. Sey Hall", group: "UGEL halls", also: ["Elizabeth Frances Sey Hall", "Sey"] },
  { name: "Jean Nelson Aka Hall", group: "UGEL halls", also: ["Jean Nelson", "Aka"] },
  { name: "Jubilee Hall", group: "Other halls" },
  { name: "Africa Union Hall", group: "Other halls", also: ["African Union Hall", "Pentagon", "Pent", "AU Hall"] },
  { name: "James Topp Nelson Yankah Hall", group: "Other halls", also: ["TF", "TF Hostel", "Nelson Yankah"] },
  { name: "Bani Hall", group: "Other halls", also: ["Bani Hostel", "Bani"] },
  { name: "Evandy Hall", group: "Other halls", also: ["Evandy Hostel", "Evandy"] },
  { name: "Empire Hall", group: "Other halls", also: ["Empire Hostel"] },
  { name: "International Students Hostel I", group: "Other halls", also: ["ISH 1", "ISH I", "International Students Hostel 1"] },
  { name: "International Students Hostel II", group: "Other halls", also: ["ISH 2", "ISH II", "International Students Hostel 2"] },
  { name: "Valco Trust Hostel Phase 1", group: "Other halls", also: ["Valco"] },
  { name: "Valco Trust Hostel Phase 2", group: "Other halls", also: ["Valco"] },
  { name: "Vikings Hostel", group: "Other halls", also: ["Vikings"] },
  { name: "Non-resident", group: "Not in a hall", also: ["Off campus", "Home", "N/A", "None"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Halls whose name or other names contain every word typed, best matches first. */
export function searchHalls(query: string): Hall[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return HALLS;
  const scored = HALLS.map((h) => {
    const names = [h.name, ...(h.also ?? [])].map(norm);
    const hit = names.find((n) => words.every((w) => n.includes(w)));
    if (!hit) return null;
    const starts = names.some((n) => n.startsWith(words[0]!)) ? 0 : 1;
    return { h, starts };
  }).filter((x): x is { h: Hall; starts: number } => x !== null);
  return scored.sort((a, b) => a.starts - b.starts).map((x) => x.h);
}

/** The listed hall a typed or saved value means, if any ("TF" → James Topp Nelson Yankah Hall). */
export function matchHall(value: string): Hall | null {
  const v = norm(value);
  if (!v) return null;
  return HALLS.find((h) => [h.name, ...(h.also ?? [])].some((n) => norm(n) === v)) ?? null;
}
