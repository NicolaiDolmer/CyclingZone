// #7928 (F5, ejer 4/12) · "underskrives automatisk om 0 dage" var forkert,
// naar fristen var under et doegn vaek. Under et doegn: timer ("i dag, om 5
// timer"). Inden for den sidste time, eller fristen passeret men endnu ikke
// koert: "inden for den naeste time".
export type DeadlineCountdown =
  | { unit: "days"; count: number }
  | { unit: "hours"; count: number }
  | { unit: "soon" };

export function deadlineCountdown(iso: string | null | undefined, now: Date = new Date()): DeadlineCountdown | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return null;
  const diffMs = target - now.getTime();
  const hourMs = 60 * 60 * 1000;
  if (diffMs <= hourMs) return { unit: "soon" };
  if (diffMs < 24 * hourMs) return { unit: "hours", count: Math.ceil(diffMs / hourMs) };
  return { unit: "days", count: Math.ceil(diffMs / (24 * hourMs)) };
}
