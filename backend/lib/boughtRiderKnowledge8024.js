// #8024 · Købt rytter: købet bevarer holdets viden, og egne ryttere kan ikke scoutes.
//
// Ejerens regler (30/11 regel B, justeret 7/12; 7/12 vinder):
//   1. Alle køb tæller: auktion, handel, bytte, signering af en kontraktfri rytter og
//      den udskudte overgang efter et etapeløb. Akademi-optag, oprykning, admin-flyt og
//      sæsonskifte er ikke køb.
//   2. Egne ryttere kan ikke scoutes. Viden om dem vokser kun med tiden og træningen
//      på holdet.
//   3. Et køb giver mindst ét kigs viden fra dag 1. Har holdet scoutet rytteren mere
//      før købet, beholdes den højere viden.
//   4. Ingen hurtigere læring for købte ryttere.
//   5. Ingen bagudvirkning: kun køb fra tændingen rammes, og ingen synlig viden falder.
//
// Kontakten `bought_keeps_knowledge_8024` i app_config er et objekt:
//   { "mode": "off" | "on", "from": <ISO-tidspunkt> | null }
// Tændt kræver BÅDE mode "on" og et gyldigt `from`. Alt andet (manglende række,
// læsefejl, "on" uden tidspunkt) er slukket, og så er alt som før denne fil.
//
// Denne fil rummer det, de tre kaldere deler:
//   potentialEstimateWriter.js  hvilke egne ryttere er købt efter tændingen
//   scoutQueue.js               en egen rytter kommer ikke i køen og startes ikke fra den
//   routes/api.js               en egen rytter afvises, før noget betales
//
// Intet her læser eller sender potentialet. Kun ejerskab, kig og tidspunkter.

import { readFlagStage } from "./featureStage.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";

export const BOUGHT_KNOWLEDGE_FLAG_KEY = "bought_keeps_knowledge_8024";

/** Regel 3: et køb svarer til mindst så mange kig. */
export const BOUGHT_MIN_LOOKS = 1;

/** Regel 1: de ejerskabshændelser, der er køb (RIDER_OWNERSHIP_REASON i riderOwnershipAudit.ts). */
export const PURCHASE_REASONS = Object.freeze([
  "auction_win",
  "trade",
  "swap",
  "free_agent_signing",
  // Parkeringen under et etapeløb stammer altid fra en auktion, en handel eller et bytte.
  "stage_race_deferred_flush",
]);

export const ACQUIRED_BASIS = Object.freeze({ SCOUTED: "bought_scouted", UNSCOUTED: "bought_unscouted" });

export const OWN_RIDER_ERROR = "own_rider";

const OFF = Object.freeze({ on: false, from: null });

/**
 * Kontaktens værdi → { on, from }. Ren funktion. `from` er et ISO-tidspunkt (UTC).
 * Tændt kræver mode "on" og et tidspunkt, der kan læses; ellers slukket.
 */
export function parseBoughtKnowledgeSwitch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return OFF;
  if (value.mode !== "on" || typeof value.from !== "string" || !value.from) return OFF;
  const at = Date.parse(value.from);
  if (!Number.isFinite(at)) return OFF;
  return { on: true, from: new Date(at).toISOString() };
}

/** Læser kontakten. Fejl og ukendte værdier er slukket (featureStage.js giver null ved fejl). */
export async function readBoughtKnowledgeSwitch(supabase) {
  return parseBoughtKnowledgeSwitch(await readFlagStage(supabase, BOUGHT_KNOWLEDGE_FLAG_KEY));
}

/**
 * Hvilke af holdets ryttere er købt efter tændingen. Ren funktion.
 *   arrivals : [{ rider_id, from_team_id, to_team_id, reason, occurred_at }]
 * Kun den seneste ankomst til holdet udefra tæller: er den et køb på eller efter
 * `from`, er rytteren købt på det tidspunkt. En oprykning på samme hold (fra = til)
 * er ikke en ankomst og flytter derfor ikke købet.
 * Returnerer Map<riderId, occurred_at>.
 */
export function latestPurchases(arrivals, teamId, from) {
  const fromMs = Date.parse(from);
  const latest = new Map();
  for (const event of arrivals ?? []) {
    if (!event?.rider_id || !event.occurred_at) continue;
    if (event.to_team_id !== teamId || event.from_team_id === teamId) continue;
    const prev = latest.get(event.rider_id);
    if (!prev || Date.parse(event.occurred_at) >= Date.parse(prev.occurred_at)) latest.set(event.rider_id, event);
  }
  const out = new Map();
  for (const [riderId, event] of latest) {
    if (!PURCHASE_REASONS.includes(event.reason)) continue;
    if (!(Date.parse(event.occurred_at) >= fromMs)) continue;
    out.set(riderId, event.occurred_at);
  }
  return out;
}

/**
 * Hvad holdet vidste ved købet. Ren funktion.
 *   lookTimes : tidspunkterne for holdets kig på rytteren
 */
export function acquiredBasisFor(lookTimes, acquiredAt) {
  const boughtMs = Date.parse(acquiredAt);
  const before = (lookTimes ?? []).some((at) => Date.parse(at) <= boughtMs);
  return before ? ACQUIRED_BASIS.SCOUTED : ACQUIRED_BASIS.UNSCOUTED;
}

/**
 * Holdets købte ryttere blandt `riderIds` (kalderen sender kun holdets egne).
 * To små opslag: ankomster til holdet siden tændingen (indekseret på to_team_id) og
 * holdets kig på netop de købte. Returnerer
 *   Map<riderId, { origin: "bought", acquiredAt, basis }>
 * Tom Map uden køb. Kaster ved databasefejl; kalderen afgør, om det er fatalt.
 */
export async function loadBoughtOrigins(supabase, { teamId, riderIds, from }) {
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  if (!teamId || !ids.length || !from) return new Map();
  const arrivals = await fetchAllRowsChunkedIn(ids, (chunk) => supabase
    .from("rider_ownership_events")
    .select("id, rider_id, from_team_id, to_team_id, reason, occurred_at")
    .eq("to_team_id", teamId)
    .gte("occurred_at", from)
    .in("rider_id", chunk)
    .order("id"));
  const purchases = latestPurchases(arrivals, teamId, from);
  if (!purchases.size) return new Map();
  const looks = await fetchAllRowsChunkedIn([...purchases.keys()], (chunk) => supabase
    .from("scout_actions").select("id, rider_id, created_at").eq("team_id", teamId).in("rider_id", chunk).order("id"));
  const lookTimes = new Map();
  for (const look of looks) {
    if (!lookTimes.has(look.rider_id)) lookTimes.set(look.rider_id, []);
    lookTimes.get(look.rider_id).push(look.created_at);
  }
  return new Map([...purchases].map(([riderId, acquiredAt]) => [riderId, {
    origin: "bought",
    acquiredAt,
    basis: acquiredBasisFor(lookTimes.get(riderId), acquiredAt),
  }]));
}

/**
 * De af `riderIds`, der står på holdet nu. Ét opslag (kunne være flere ved mange id'er).
 * Tom mængde uden id'er.
 */
export async function loadOwnRiderIds(supabase, { teamId, riderIds }) {
  const ids = [...new Set((riderIds ?? []).filter(Boolean))];
  if (!teamId || !ids.length) return new Set();
  const rows = await fetchAllRowsChunkedIn(ids, (chunk) => supabase
    .from("riders").select("id, team_id").eq("team_id", teamId).in("id", chunk).order("id"));
  return new Set(rows.map((row) => row.id));
}

/**
 * Regel 2 på serveren: må holdet sende en spejder efter denne rytter?
 * Returnerer null (ja) eller { ok: false, error: "own_rider" }.
 * Slukket kontakt: null uden at slå rytteren op, så alt er som før.
 * Kaldes FØR kapacitet og betaling; et kig, der aldrig kan starte, må ikke svare
 * "capacity", for så lægger ruten det i kø.
 */
export async function refuseOwnRiderScout(supabase, { teamId, riderId }) {
  if (!(await readBoughtKnowledgeSwitch(supabase)).on) return null;
  const own = await loadOwnRiderIds(supabase, { teamId, riderIds: [riderId] });
  return own.has(riderId) ? { ok: false, error: OWN_RIDER_ERROR } : null;
}

/**
 * Skriver `acquired_basis` på de gemte skøn for købte ryttere, hvor den mangler.
 * Kun til måling. Højst to UPDATE pr. hold, og kun rækker uden værdi røres, så en
 * gentagelse intet skriver. Kaster ALDRIG: skønnet er allerede skrevet, og målingen
 * må ikke kunne vælte det (heller ikke hvis kolonnen ikke findes endnu).
 * Returnerer { stamped } eller { failed: true }.
 */
export async function stampAcquiredBasis(supabase, { teamId, origins, table, log = console }) {
  try {
    let stamped = 0;
    for (const basis of Object.values(ACQUIRED_BASIS)) {
      const ids = [...(origins ?? [])].filter(([, origin]) => origin?.basis === basis).map(([riderId]) => riderId);
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase
          .from(table)
          .update({ acquired_basis: basis })
          .eq("team_id", teamId)
          .in("rider_id", ids.slice(i, i + 200))
          .is("acquired_basis", null)
          .select("rider_id");
        if (error) throw new Error(error.message ?? String(error));
        stamped += (data ?? []).length;
      }
    }
    return { stamped };
  } catch (err) {
    // best-effort: kun en måling. Kun hold og fejl logges, aldrig tal.
    log?.warn?.(`[bought-knowledge-8024] acquired_basis not stamped for team ${teamId}: ${err?.message ?? err}`);
    return { failed: true };
  }
}
