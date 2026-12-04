// #7928 (ejer 4/12, W1 + W2) · Preview-scenarie: bestyrelsens tillæg på sponsorpengene.
//
// ?sponsor7928=1 (husket i sessionStorage) beriger de delte mock-svar med det,
// de nye linjer læser: sæsonstartens kontrakt-række med metadata (base +
// modifier), Boardroom-payloadens passiveModifier/sponsorEffect, prognosens
// default-aftale og åbne sponsortilbud med bestyrelsens modifier. Alle tal er
// opdigtede (ingen spillerdata). Uden parameteren: svarene er uændrede, så
// Playwright-fixturerne (mockHandlers.js) ikke flytter sig.

const STORAGE_KEY = "preview.sponsor7928";

export function sponsor7928PreviewActive(): boolean {
  try {
    if (typeof window === "undefined") return false;
    if (new URLSearchParams(window.location.search).get("sponsor7928") === "1") {
      window.sessionStorage.setItem(STORAGE_KEY, "1");
      return true;
    }
    return window.sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const MODIFIER = 1.2;
const CONTRACT_BASE = 150_000;
const PAID = Math.round(CONTRACT_BASE * MODIFIER);
// Sæsonens løbende sponsorpenge i SAMME tilstand som /api/sponsor/contract-mocken
// (mockHandlers.js): etaper 1.350 + 1.350 + 450, underskrift 5.000, resultat
// 11.500 + 3.500. Backend summerer samme fire typer (S2_SOURCE_REASON_CODES),
// så Økonomi → Sponsor og prognosens S2-kolonne viser samme tal.
const IN_SEASON_BONUS = 1_350 + 1_350 + 450 + 5_000 + 11_500 + 3_500;
const SPONSOR_EFFECT = { seasonNumber: 2, contractBase: CONTRACT_BASE, paid: PAID, bonus: PAID - CONTRACT_BASE, pct: 20 };
const TARGET = 200_000;

type Json = Record<string, any>;

function offer(variant: string, sponsorName: string, fraction: number, share: number, lengthSeasons: number, clauses: Json[] = []) {
  return {
    variant,
    sponsorName,
    guaranteedBase: Math.round(TARGET * fraction),
    guaranteedFraction: fraction,
    raceDayShare: share,
    perRaceDayRate: Math.round((TARGET * share) / 108),
    lengthSeasons,
    clauses,
  };
}

// Serverens faste rækkefølge (sponsorOffers.js); siden sorterer selv.
const OFFERS = [
  offer("safe", "Halden Insurance", 0.92, 0.08, 1),
  offer("loyal", "Brekke Tools", 0.78, 0.18, 3, [{ type: "signing", amount: 16_000 }]),
  offer("racing", "Ostra Cycles", 0.5, 0.58, 1),
  offer("results", "Lumen Aero", 0.6, 0.12, 2, [
    { type: "stage_win", amount: 7_000 },
    { type: "podium", amount: 2_800 },
    { type: "results_cap", amount: 106_000 },
  ]),
  offer("ambition", "Corvo Wines", 0.7, 0.2, 2, [{ type: "season_objective", objective: "top_40pct", amount: 76_000 }]),
];
const DEFAULT_OFFER = OFFERS[0];

function transform(pathname: string, body: Json | null): unknown {
  if (pathname.endsWith("/api/sponsor/offers")) {
    return {
      negotiable: true,
      immediate: false,
      upcomingSeasonNumber: 3,
      pendingVariant: null,
      offers: OFFERS,
      stageCounts: { byTier: { 1: 124, 2: 108, 3: 96 }, fallbackDays: 60 },
      teamDivision: 2,
      boardModifier: MODIFIER,
      // #7928 (F10) · Placering lige nu ved saesonmaalet (opdigtet).
      divisionStanding: { rank: 9, poolSize: 20 },
    };
  }
  if (!body) return undefined;
  if (pathname.endsWith("/api/sponsor/contract") && body.contract) {
    const transactions = (body.season?.transactions ?? []).map((tx: Json) => (tx.type === "sponsor"
      ? {
          ...tx,
          amount: PAID,
          metadata: { code: "tx.sponsor.seasonStartContract", params: { base: CONTRACT_BASE, modifier: MODIFIER, sponsor: body.contract.sponsor_name } },
        }
      : tx));
    return {
      ...body,
      contract: { ...body.contract, guaranteed_base: CONTRACT_BASE, length_seasons: 1, start_season: 2, expires_after_season: 2 },
      earnings: body.earnings ? { ...body.earnings, base: PAID, total: body.earnings.total - body.earnings.base + PAID } : body.earnings,
      season: { ...body.season, stagesTotal: 108, transactions },
    };
  }
  if (pathname.endsWith("/api/board/room")) {
    return {
      ...body,
      confidence: body.confidence ? { ...body.confidence, value: 84 } : body.confidence,
      passiveModifier: { satisfaction: 84, modifier: MODIFIER, pct: 20, band: "strong_boost" },
      sponsorEffect: SPONSOR_EFFECT,
    };
  }
  if (pathname.endsWith("/api/me/finance-forecast")) {
    const chosen = typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("sponsorChosen") === "1";
    const patch = (f: Json, i: number) => {
      if (i !== 0) return f;
      const gross = DEFAULT_OFFER.guaranteedBase;
      const base = Math.round(gross * MODIFIER);
      const delta = base - (f.projected_sponsor ?? 0);
      return {
        ...f,
        projected_sponsor: base,
        projected_sponsor_base: base,
        projected_sponsor_variable: 0,
        projected_net: (f.projected_net ?? 0) + delta,
        confidence_low: (f.confidence_low ?? 0) + delta,
        confidence_high: (f.confidence_high ?? 0) + delta,
        inputs: {
          ...f.inputs,
          sponsor_base: gross,
          sponsor_variable: 0,
          sponsor_mode: "contract",
          // ?sponsorChosen=1: valgt sponsor (pending), så "Sponsor pr. etape" får sit beløb (#7928 Q13).
          sponsor_source: chosen ? "pending" : "default",
          sponsor_stage_pool: chosen ? Math.round(TARGET * DEFAULT_OFFER.raceDayShare) : null,
          board_modifier: MODIFIER,
          sponsor_breakdown: {
            ...(f.inputs?.sponsor_breakdown ?? {}),
            mode: "contract",
            base: gross,
            variable: 0,
            gross_sponsor: gross,
            per_race_day_rate: DEFAULT_OFFER.perRaceDayRate,
            sponsor_name: DEFAULT_OFFER.sponsorName,
          },
        },
      };
    };
    const forecasts = Array.isArray(body.forecasts) ? body.forecasts.map(patch) : body.forecasts;
    const root = patch(body, 0);
    return { ...root, forecasts };
  }
  if (pathname.endsWith("/api/finance/season-switch-preview")) {
    return {
      ...body,
      season: { ...(body.season ?? {}), current_number: 2, next_number: 3 },
      s2: body.s2 ? { ...body.s2, sponsor_season_start: PAID, sponsor_in_season_bonus: IN_SEASON_BONUS, sponsor_board_effect: SPONSOR_EFFECT } : body.s2,
    };
  }
  return undefined;
}

/** Efterbehandler et mock-svar med scenariet. Uden ?sponsor7928=1: svaret uændret. */
export async function withSponsor7928Preview(url: string, method: string, response: Response): Promise<Response> {
  if (!sponsor7928PreviewActive() || method !== "GET" || !response) return response;
  let pathname: string;
  try { pathname = new URL(url, window.location.origin).pathname; } catch { return response; }
  if (!/\/api\/(sponsor\/(offers|contract)|board\/room|me\/finance-forecast|finance\/season-switch-preview)$/.test(pathname)) return response;
  let body: Json | null;
  try { body = await response.clone().json(); } catch { body = null; }
  const next = transform(pathname, body);
  if (next === undefined) return response;
  return new Response(JSON.stringify(next), { status: 200, headers: { "Content-Type": "application/json" } });
}
