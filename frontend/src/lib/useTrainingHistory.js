// useTrainingHistory — træningsrapport-historik (#1533).
//
// Henter de seneste ~30 dages daglige trænings-kørsler for det indloggede holds
// EGNE ryttere direkte fra training_day_runs (RLS: SELECT kun for holdets ejer,
// indeks på (team_id, tick_date DESC)). Ingen ny datamodel — al historik er
// allerede persisteret af daily-training-engine (én report JSONB pr. dag).
//
// Spejler useTraining-formen (loading + refresh), men er en ren SELECT-hook uden
// mutationer. Bruges af TrainingPage (historik-liste) + rytterprofilen
// (per-rytter-udsnit via riderHistoryFromRuns).

import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "./supabase";
import { getAuthedUser } from "./getAuthedUser.js";
import { copenhagenDayKey } from "./raceCentre.js";
import { seasonReceiptState, seasonReceiptView, SEASON_RECEIPT_UNKNOWN } from "./trainingReport.js";
import { fetchAllRows } from "./supabasePagination.js";
import { aggregateTrainingRuns } from "./trainingDailyReceipt.ts";
import { fetchPlayerFeatureFlags } from "./playerFeatureFlags.js";

// #6490 trin b1: binær kontakt (kun "on" tænder; serveren svarer false på "beta").
export const TRAINING_HISTORY_FROM_TICKS_FLAG_KEY = "training_history_from_ticks_6490";

// Vinduet historikken dækker (dage tilbage). Matcher idx_training_day_runs_team_date.
export const HISTORY_DAYS = 30;

// Dansk ISO-dato (YYYY-MM-DD) for "nu minus N dage". tick_date er en DATE-kolonne,
// så vi sammenligner mod en ren dato-streng (ingen klokkeslæt).
function sinceDate(days, now = new Date()) {
  const d = new Date(now);
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

// #4293: kvitteringens tilstand, klar til at sættes. Datoen udledes på
// KALENDERDAGS-aksen (Europe/Copenhagen, samme akse som tick_date, jf.
// docs/CALENDAR_RULES.md §0) — ikke browserens og ikke UTC's: 2026-08-27T22:00Z
// ER 28/8 kl. 00:00 i København, så en UTC-baseret "i dag" ville vise sæsonen
// som ikke-begyndt de første to timer af dens egen første dag.
//
// copenhagenDayKey kaster aldrig (kontrakt + test i raceCentre.js: en zone
// runtime'en ikke kender giver null, ikke RangeError), så et opslag her kan
// ikke rive resten af refresh() med sig. Fallbacken er UTC-dagen, samme kilde
// som 30-dages-vinduet.
//
//   seasonRuns : sæsonens hentede dage, eller null når hentningen fejlede
function receiptState(activeStart, seasonRuns) {
  const today = copenhagenDayKey(Date.now()) ?? sinceDate(0);
  return seasonReceiptView(seasonReceiptState(activeStart, today), seasonRuns);
}

// #9056: `enabled` lader en side vente med hentningen, til historikken skal vises.
// Et gennemsnitshold fylder ca. 5 MB JSON for 30 dage (målt i prod 16/12), og
// rytterprofilen hentede det ved hver åbning, også når ingen fane brugte det.
// Mens `enabled` er false, står `loading` på true: der er intet svar endnu, og
// et tomt svar må aldrig ligne "ingen træning".
// Første aktivering bliver hængende: går `enabled` fra true til false og tilbage
// (fane væk og tilbage), hentes der ikke igen. `refresh` henter altid på ny.
/** @param {{ enabled?: boolean }} [options] */
export function useTrainingHistory({ enabled = true } = {}) {
  const [runs, setRuns] = useState([]);     // [{ tick_date, executed_by, bonus_applied, report }] — seneste 30 dage
  const [rawRuns, setRawRuns] = useState([]);
  const [rawSeasonRuns, setRawSeasonRuns] = useState([]);
  const [seasonRuns, setSeasonRuns] = useState([]); // samme form, men kun dage i den AKTIVE sæson (#3709 trin 1)
  const [seasonStart, setSeasonStart] = useState(null); // "YYYY-MM-DD" | null
  // #4293: "unknown" | "notStarted" | "noDays" | "running" — se
  // seasonReceiptState + seasonReceiptView. En sæson kan være `active` med en
  // start_date i FREMTIDEN (interregnum mellem to sæsoner), og en kørende sæson
  // kan endnu ikke have en eneste træningsdag. Ingen af de to tilstande fandtes
  // før: begge blev vist som et målt "+0".
  const [seasonState, setSeasonState] = useState(SEASON_RECEIPT_UNKNOWN);
  const [loading, setLoading] = useState(true);
  // #7745: a failed fetch is an error state, never an empty history.
  const [error, setError] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(false);
    let activeStart = null;
    // #6490: kontakten hentes samtidig med resten; fejl = {} = den gamle læsevej.
    const flagsPromise = fetchPlayerFeatureFlags();
    try {
      const user = await getAuthedUser();
      if (!user) { setRuns([]); setRawRuns([]); setSeasonRuns([]); setRawSeasonRuns([]); setSeasonState(SEASON_RECEIPT_UNKNOWN); return; }
      const { data: myTeam } = await supabase
        .from("teams")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle();
      if (!myTeam) { setRuns([]); setRawRuns([]); setSeasonRuns([]); setRawSeasonRuns([]); setSeasonState(SEASON_RECEIPT_UNKNOWN); return; }

      // #3709 trin 1: kvitteringens enhed er point pr. SÆSON, så vinduet skal
      // kende sæsonstarten. Sæson 1 kørte 34 dage (22/6 til 26/7, målt 14/8), så
      // 30-dages-vinduet kan i sig selv være kortere end sæsonen. Vi henter
      // derfor fra det TIDLIGSTE af de to datoer og deler resultatet bagefter,
      // så `runs` beholder sin 30-dages-kontrakt (TrainingHistory + profilens
      // 30-dages-trend siger begge "30 dage") mens `seasonRuns` er sæsonen.
      const { data: season, error: seasonError } = await supabase
        .from("seasons")
        .select("id, start_date")
        .eq("status", "active")
        .maybeSingle();
      // En manglende/fejlende sæson må ikke fabrikere et sæsontal: seasonStart
      // bliver null, seasonAbilityGains returnerer null, og fladen viser en
      // afventende tilstand i stedet for et opfundet "+0".
      activeStart = !seasonError && season?.start_date ? String(season.start_date) : null;
      setSeasonStart(activeStart);

      const windowStart = sinceDate(HISTORY_DAYS);
      const since = activeStart && activeStart < windowStart ? activeStart : windowStart;

      // RLS begrænser allerede til egne hold; team_id-filteret holder query'et
      // på det aktive hold (samme indeks (team_id, tick_date DESC)).
      // #6490 trin b1: med kontakten tændt kommer rytterne fra kvitteringerne via
      // training_history_runs (samme rækker, kolonner og ejerskabstjek som RLS).
      const fromTicks = (await flagsPromise)?.[TRAINING_HISTORY_FROM_TICKS_FLAG_KEY] === true;
      // Funktionen står ikke i de genererede database-typer, før migrationen er applied.
      const rpcClient = /** @type {any} */ (supabase);
      const data = await fetchAllRows(() => (fromTicks
        ? rpcClient.rpc("training_history_runs", { p_team_id: myTeam.id, p_since: since })
        : supabase.from("training_day_runs"))
        .select("id, season_id, squad, game_day, created_at, tick_date, executed_by, bonus_applied, report")
        .eq("team_id", myTeam.id)
        .gte("tick_date", since)
        .order("tick_date", { ascending: false })
        .order("game_day", { ascending: true })
        .order("id", { ascending: true }));
      {
        setRawRuns(data.filter(run=>String(run.tick_date)>=windowStart));
        const rows = aggregateTrainingRuns(data).map(run => ({
          ...run, previous_season: Boolean(season?.id && run.season_id && run.season_id !== season.id),
        }));
        const rawSeasonRows = activeStart ? data.filter(run =>
          String(run.tick_date) >= activeStart && (!season?.id || !run.season_id || run.season_id === season.id)) : [];
        setRawSeasonRuns(rawSeasonRows);
        const seasonRows = aggregateTrainingRuns(rawSeasonRows);
        setRuns(rows.filter((r) => String(r.tick_date) >= windowStart));
        setSeasonRuns(seasonRows);
        // Tilstanden afgøres FØRST her, EFTER at dagene er sat: en kørende
        // sæson uden en eneste træningsdag (sæsonens første morgen, før dagens
        // tick) er ikke et målt "+0", men en sæson der lige er begyndt. Se
        // seasonReceiptView.
        setSeasonState(receiptState(activeStart, seasonRows));
      }
    } catch {
      setError(true);
      setSeasonState(receiptState(activeStart, null));
    } finally {
      setLoading(false);
    }
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    refresh();
  }, [enabled, refresh]);

  // The only history renderer has required date receipts since #6030. Keep raw
  // data under its explicit fields, never as a temporary default UI shape.
  return { runs, rawRuns, rawSeasonRuns,
    seasonRuns,
    seasonStart, seasonState, loading, error, refresh };
}
