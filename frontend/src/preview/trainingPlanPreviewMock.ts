// #9173 · Preview: rytterens faste valg (POST/DELETE /api/training/:riderId og POST /api/training/bulk). Uden den svarede
// preview ok uden at gemme, saa I dag sagde "Gemt" og viste det gamle valg. Kun preview-seedet aendres.
import { RECOVERY_FOCUS, RECOVERY_INTENSITY, SESSION_INTENSITY_V3 } from "../lib/trainingDayTypes.js";

type Plan = { focus: string; intensity: string };
type Seed = { plans?: Record<string, Plan>; condition?: Record<string, unknown>; effortLevels?: boolean };
type Body = { riderIds?: unknown; dayType?: unknown; session?: unknown; effort?: unknown } | null;

// Som programForChoice i backend/lib/trainingDayTypes.js: traeningen huskes hen over Hvile.
function planOf(body: Body, before: Plan | undefined, effortLevels: boolean): Plan | null {
  if (body?.dayType === "rest") return { focus: before?.focus ?? "endurance", intensity: "rest" };
  if (body?.dayType === "recovery") return { focus: RECOVERY_FOCUS, intensity: RECOVERY_INTENSITY };
  const session = typeof body?.session === "string" ? body.session : "";
  const own = (SESSION_INTENSITY_V3 as Record<string, string>)[session];
  return own ? { focus: session, intensity: effortLevels && typeof body?.effort === "string" ? body.effort : own } : null;
}

export function trainingPlanMockRoute(
  method: string, pathname: string, body: Body, seed: Seed,
): { status: number; body: Record<string, unknown> } | null {
  const target = pathname.match(/^\/api\/training\/([^/]+)\/?$/)?.[1];
  const owned = (id: unknown): id is string => typeof id === "string" && id in (seed.condition ?? {});
  const bulk = target === "bulk" && method === "POST";
  if (!bulk && !(owned(target) && (method === "POST" || method === "DELETE"))) return null;
  const plans = (seed.plans ??= {});
  if (method === "DELETE") {
    delete plans[target as string];
    return { status: 200, body: { ok: true, riderId: target, plan: null } };
  }
  const asked = bulk ? (Array.isArray(body?.riderIds) ? body.riderIds : []) : [target];
  const ids = asked.filter(owned);
  for (const id of ids) {
    const plan = planOf(body, plans[id], seed.effortLevels === true);
    if (!plan) return { status: 400, body: { error: "invalid_session" } };
    plans[id] = plan;
  }
  return bulk
    ? { status: 200, body: { ok: true, applied: ids.length, appliedRiderIds: ids, skipped: { notOwned: asked.filter((id) => !owned(id)), noSlots: [], hasPlan: [] }, plans: { ...plans } } }
    : { status: 200, body: { ok: true, riderId: target, plan: plans[target as string] } };
}
