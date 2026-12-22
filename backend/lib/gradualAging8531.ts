// #8531 (ejer 16/12 + 22/12): aldringen falder gradvist gennem sæsonen, ét helt point ad gangen.
// Bag kontakten gradual_aging_8531 (kun "on" tænder). Slukket: hele faldet ved sæsonskiftet, som før.
//
// Skiftet regner det samme fald som før, men gemmer det som en plan (rider_aging_plan). Hver nat
// trækker databasen de forfaldne point under samme lås som træningen (apply_due_rider_aging).
// Spillerens side læser kun kvitteringerne for det, der ER faldet (rider_aging_falls); planen
// forlader aldrig serveren. SQL: database/2026-12-22-8531-gradual-aging.sql.
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";
import { resolveFixedCalendarAnchor } from "./calendarStartDate.js";
import { copenhagenDateString } from "./copenhagenTime.js";
import { readFlagStage } from "./featureStage.js";
import { shouldAlertOnChange } from "./opsAlertDedupe.js";
import { seededUnitMixed } from "./riderProgression.js";
import { readAll } from "./readAll.ts";

export const GRADUAL_AGING_FLAG = "gradual_aging_8531";

/** Evnerne, som apply_rider_development skriver. Holdarbejde og lederskab falder aldrig (#9681). */
export const AGING_ABILITIES: readonly string[] = Object.freeze(VISIBLE_ABILITIES.filter((key: string) => key !== "teamwork" && key !== "leadership"));

const BATCH = 100;
const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

type Levels = Record<string, number>;
export type AgingPoint = { ability: string; point_no: number; due_date: string; adds_wear: boolean };
export type AgingFall = { fall_date: string; season_number: number; changes: { ability: string; from: number; to: number }[]; abilities: Levels; created_at: string };

/** Kaster ved læsefejl: et skifte eller et fald må aldrig gætte på kontakten. */
export async function isGradualAgingOn(supabase: any): Promise<boolean> {
  return (await readFlagStage(supabase, GRADUAL_AGING_FLAG, { strict: true })) === "on";
}

/**
 * Kun den gamle kalenderdags-sti, som gemmer uden databasens værn. En fejlet læsning tænder det:
 * det ekstra tjek kan aldrig gemme noget forkert.
 */
export async function isAgingGuardOn(supabase: any): Promise<boolean> {
  try { return await isGradualAgingOn(supabase); } catch { return true; } // catch-ok: værnet er den sikre side
}

/**
 * Datoerne, et point kan falde på: sæsonens løbsdatoer undtagen den sidste. Pointet falder, når
 * datoen er slut, så det sidste falder natten før sidste løbsdag, og planen er tom før næste skifte.
 */
export function agingDates({ seasonNumber, seasonStartDate }: { seasonNumber: number; seasonStartDate: string }): string[] {
  const { firstRaceDay, raceDays } = resolveFixedCalendarAnchor({ seasonNumber, seasonStartDate });
  return Array.from({ length: raceDays - 1 }, (_, i) =>
    new Date(Date.parse(`${firstRaceDay}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
}

/**
 * Rytterens plan: præcis faldet fra `before` til `after`, jævnt over `dates`. Fast og genskabelig:
 * rytter + sæson giver altid samme plan, og hver rytter har sin egen forskydning. REN.
 */
export function buildAgingPlan({ riderId, seasonNumber, before, after, dates, addsWear }: {
  riderId: string; seasonNumber: number; before: Levels; after: Levels; dates: string[]; addsWear: boolean;
}): AgingPoint[] {
  const unit = (part: string) => seededUnitMixed(`aging-plan:${riderId}:${seasonNumber}:${part}`);
  const points = AGING_ABILITIES.flatMap((ability) => {
    const drop = (before[ability] ?? 0) - (after[ability] ?? 0);
    const shift = unit(ability);
    // Evnens egne point ligger jævnt; forskydningen fletter evnerne mellem hinanden.
    return Array.from({ length: Math.max(0, drop) }, (_, i) => ({ ability, point_no: i + 1, at: (i + shift) / drop }));
  }).sort((a, b) => a.at - b.at || a.ability.localeCompare(b.ability));
  const shift = unit("start");
  return points.map(({ ability, point_no }, i) => ({
    ability, point_no, adds_wear: addsWear, due_date: dates[Math.floor(((i + shift) / points.length) * dates.length)],
  }));
}

/**
 * Sæsonskiftet, før noget læses: resten af tidligere sæsoners fald trækkes, så den nye aldring altid
 * regnes af rytterens rigtige niveau. Gælder også med slukket kontakt (den kan være slukket midt i
 * en sæson). Tabellen må kun mangle, mens kontakten er slukket.
 */
export async function prepareSeasonAging({ supabase, seasonId, seasonNumber, now }: { supabase: any; seasonId: string; seasonNumber: number; now: Date }) {
  const on = await isGradualAgingOn(supabase);
  const { data: open, error } = await supabase.from("rider_aging_plan").select("season_number")
    .is("applied_at", null).order("season_number", { ascending: true }).range(0, 0); // den ældste åbne plan
  if (error && (on || !MISSING_TABLE.has(error.code))) throw new Error(`rider_aging_plan: ${error.message}`);
  if (open?.length && open[0].season_number < seasonNumber) await applyAging({ supabase, closeDate: copenhagenDateString(now), now, beforeSeason: seasonNumber });
  if (!on) return null;

  const { data: season, error: seasonError } = await supabase.from("seasons").select("start_date").eq("id", seasonId).maybeSingle();
  if (seasonError || !season?.start_date) throw new Error(`gradual aging: season start date: ${seasonError?.message ?? "missing"}`);
  const aiTeams = await readAll<{ id: string }>(() => supabase.from("teams").select("id").eq("is_ai", true));
  return {
    dates: agingDates({ seasonNumber, seasonStartDate: season.start_date }),
    aiTeamIds: new Set<string>(aiTeams.map((team) => team.id)),
  };
}

/** Trækker forfaldne point i små bidder af hele hold, så ingen træning venter længe på en lås. */
async function applyAging({ supabase, closeDate, now, beforeSeason = null }: { supabase: any; closeDate: string; now: Date; beforeSeason?: number | null }) {
  let points = 0;
  for (;;) {
    const { data, error } = await supabase.rpc("apply_due_rider_aging", {
      p_close_date: closeDate, p_now: now.toISOString(), p_limit: BATCH, p_before_season: beforeSeason,
    });
    if (error) throw new Error(`apply_due_rider_aging: ${error.message}`);
    points += data.points;
    if (data.blocked || !data.riders) return { points, blocked: data.blocked ?? null };
  }
}

/** Datoen i går i dansk tid: den seneste dato, der er slut. */
const dayBefore = (now: Date): string =>
  new Date(Date.parse(`${copenhagenDateString(now)}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Nattens fald: alt, der er forfaldet til og med i går. Mistede dage indhentes af næste kørsel. */
export async function runGradualAgingTick({ supabase, now }: { supabase: any; now: Date }) {
  if (!(await isGradualAgingOn(supabase))) return { points: 0, blocked: "off" };
  return applyAging({ supabase, closeDate: dayBefore(now), now });
}

const OVERDUE_ALERT_KEY = "gradual_aging_overdue_8531";

/**
 * Cronens indgang: nattens fald, og derefter alarm, hvis et point er mere end et døgn over tiden
 * (fx fordi en etape aldrig blev kørt færdig, så databasen bliver ved med at vente). Én alarm pr.
 * tilstand og derefter én i døgnet. Kun dato og årsag sendes, aldrig hvem der falder eller hvor meget.
 */
export async function runGradualAgingCron({ supabase, now, captureException }: {
  supabase: any; now: Date; captureException: (error: Error, context?: any) => void;
}) {
  const result = await runGradualAgingTick({ supabase, now });
  if (result.blocked === "off") return { ...result, overdueSince: null };
  const { data, error } = await supabase.from("rider_aging_plan").select("due_date").is("applied_at", null)
    .lt("due_date", dayBefore(now)).order("due_date", { ascending: true }).range(0, 0);
  if (error) throw new Error(`rider_aging_plan: ${error.message}`);
  const overdueSince: string | null = data?.[0]?.due_date ?? null;
  // Spørges også uden fund: ellers står den gamle tilstand, og et nyt brud ville tie.
  const { alert } = await shouldAlertOnChange({
    supabase, alertKey: OVERDUE_ALERT_KEY, signature: overdueSince ?? "", now,
    reAlertAfterMs: overdueSince ? 86_400_000 : null, captureExceptionFn: captureException,
  });
  if (overdueSince && alert) {
    console.error(`Gradual aging is overdue since ${overdueSince} (${result.blocked ?? "not blocked"})`);
    captureException(new Error("Gradual aging: ability points are more than a day overdue"), {
      tags: { cron: "gradual aging" }, fingerprint: ["gradual-aging-overdue"], extra: { overdueSince, blocked: result.blocked },
    });
  }
  return { ...result, overdueSince };
}

// ── Træningens værn ──────────────────────────────────────────────────────────

export const isAbilitiesChangedError = (error: any): boolean => /Rider abilities changed; retry/.test(String(error?.message ?? ""));

type AbilityUpdate = { riderId: string; patch: Record<string, any>; observed?: Levels };

/** Lægger de evner, motoren læste, på hver gemning. Databasen afviser, hvis de er ændret siden. */
export function withObservedAbilities(updates: AbilityUpdate[], abilityRows: any[]): AbilityUpdate[] {
  const byRider = new Map(abilityRows.map((row) => [row.rider_id, row]));
  return updates.map((update) => {
    const row = byRider.get(update.riderId);
    return row ? { ...update, observed: Object.fromEntries(VISIBLE_ABILITIES.filter((key: string) => row[key] !== undefined).map((key: string) => [key, row[key]])) } : update;
  });
}

/**
 * Den gamle kalenderdags-sti (hold uden løbsdage) gemmer uden databasens værn. Her gemmes kun, hvis
 * evnerne stadig er dem, motoren læste; ellers lægges fremgangen oven på det nye niveau.
 */
export async function saveAbilityPatchOnObserved(supabase: any, { riderId, patch, observed }: AbilityUpdate): Promise<void> {
  const keys = VISIBLE_ABILITIES.filter((key: string) => key in patch);
  let level: Levels = observed ?? {};
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const next = { ...patch, ...Object.fromEntries(keys.map((key: string) => [key, patch[key] - (observed?.[key] ?? 0) + (level[key] ?? 0)])) };
    let query = supabase.from("rider_derived_abilities").update(next).eq("rider_id", riderId);
    for (const key of keys) query = level[key] == null ? query.is(key, null) : query.eq(key, level[key]);
    const { data, error } = await query.select("rider_id");
    if (error) throw new Error(`abilities update ${riderId}: ${error.message}`);
    if (data?.length) return;
    const { data: row, error: readError } = await supabase.from("rider_derived_abilities").select("*").eq("rider_id", riderId).maybeSingle();
    if (readError || !row) throw new Error(`abilities update ${riderId}: ${readError?.message ?? "row not found"}`);
    level = row;
  }
  throw new Error(`abilities update ${riderId}: abilities kept changing`);
}

// ── Rytterens side ───────────────────────────────────────────────────────────

/**
 * Lægger det skete fald på udviklingshistorikken: det senest gemte niveau er datoens slutniveau, og
 * `falls` siger hvilke evner der faldt. Afregnes datoens træning først efter faldet, er træningens
 * billede det nyeste. Begge tidspunkter er databasens eget ur. Uden kvitteringer er historikken uændret.
 */
export async function withAgingFalls(supabase: any, riderId: string, history: any[]): Promise<any[]> {
  // schema-columns-ok: database/2026-12-22-8531-gradual-aging.sql
  const { data, error } = await supabase.from("rider_aging_falls").select("fall_date, season_number, changes, abilities, created_at")
    .eq("rider_id", riderId).order("fall_date", { ascending: false }).limit(200);
  if (error && !MISSING_TABLE.has(error.code)) throw error;
  if (!data?.length) return history;
  const byDate = new Map(history.map((row) => [row.snapshot_date, row]));
  for (const fall of [...(data as AgingFall[])].sort((a, b) => a.season_number - b.season_number)) {
    const row = byDate.get(fall.fall_date);
    const falls = [...(row?.falls ?? []), ...fall.changes.map(({ ability, from, to }) => ({ ability, from, to, season: fall.season_number }))];
    // Skiftets eget billede (ny sæson, samme dato) er senere end faldet og beholder sine evner.
    const keepsLevel = row && ((row.season_number ?? 0) > fall.season_number || Date.parse(row.created_at) > Date.parse(fall.created_at));
    byDate.set(fall.fall_date, keepsLevel ? { ...row, falls } : {
      ...row, snapshot_date: fall.fall_date, season_number: fall.season_number, source: row?.source ?? "aging", falls,
      abilities: Object.fromEntries(VISIBLE_ABILITIES.map((key: string) => [key, fall.abilities[key]])),
    });
  }
  return [...byDate.values()].sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
}
