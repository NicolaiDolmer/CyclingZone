// #9447 · Oekonomis nye Overblik (ejerens tegning okon2, 17/12): den rene del.
//
// Alt her er ren regning paa tal, som siden allerede har hentet, saa det kan
// testes direkte med node --test. Reglen fra den primaere session (A1): kurven og
// "Seneste doegn" laeses af posteringernes `after_balance`. Mangler et tal, vises
// linjen ikke; der gaettes aldrig, og der skrives aldrig 0 i stedet for et tal.

export interface FinanceTx {
  id: string;
  created_at: string;
  amount: number;
  after_balance?: number | null;
  type?: string | null;
  reason_code?: string | null;
  race_id?: string | null;
  description?: string | null;
  metadata?: unknown;
}

export interface BalancePoint {
  at: number;
  balance: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function timeOf(tx: FinanceTx): number {
  const at = Date.parse(tx.created_at);
  return Number.isFinite(at) ? at : Number.NaN;
}

function isNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Posteringerne i tidsorden (aeldste foerst); raekker uden gyldig tid falder fra. */
function chronological(txs: FinanceTx[] | null | undefined): FinanceTx[] {
  return (Array.isArray(txs) ? txs : [])
    .map((tx, index) => ({ tx, index, at: timeOf(tx) }))
    .filter((row) => Number.isFinite(row.at))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map((row) => row.tx);
}

/**
 * Saldoen over saesonen: et punkt pr. postering med `after_balance`. Til sidst
 * dagens saldo, saa slutpunktet altid er det tal, der staar over kurven. Under to
 * punkter er der ingen kurve at tegne (tom liste).
 */
export function balanceSeries(
  txs: FinanceTx[] | null | undefined,
  currentBalance: number | null | undefined,
  nowMs: number,
): BalancePoint[] {
  const points = chronological(txs)
    .filter((tx) => isNum(tx.after_balance))
    .map((tx) => ({ at: timeOf(tx), balance: tx.after_balance as number }));
  if (points.length === 0) return [];
  if (isNum(currentBalance) && points[points.length - 1].balance !== currentBalance) {
    points.push({ at: Math.max(nowMs, points[points.length - 1].at), balance: currentBalance });
  }
  return points.length >= 2 ? points : [];
}

export interface LastDay {
  delta: number;
  /** Doegnets posteringer, nyeste foerst. */
  postings: FinanceTx[];
}

/**
 * "Seneste doegn": dagens saldo minus saldoen efter den seneste postering, der er
 * aeldre end 24 timer. null, naar der ikke er sket noget i doegnet, naar ingen
 * postering er aeldre end 24 timer, eller naar den mangler sin saldo (A1).
 */
export function lastDayChange(
  txs: FinanceTx[] | null | undefined,
  currentBalance: number | null | undefined,
  nowMs: number,
): LastDay | null {
  if (!isNum(currentBalance)) return null;
  const cutoff = nowMs - DAY_MS;
  const ordered = chronological(txs);
  const older = ordered.filter((tx) => timeOf(tx) <= cutoff);
  const recent = ordered.filter((tx) => timeOf(tx) > cutoff);
  if (recent.length === 0 || older.length === 0) return null;
  const baseline = older[older.length - 1];
  if (!isNum(baseline.after_balance)) return null;
  return { delta: currentBalance - baseline.after_balance, postings: recent.reverse() };
}

// ── Regnskabskortet ─────────────────────────────────────────────────────────

/** En linje i en udfoldning. `label` er en i18n-noegle (med navnerum). */
export interface DetailRow {
  key: string;
  label: string;
  /** Et navn, der vises som det er (loebets navn), i stedet for en noegle. */
  rawLabel?: string;
  params?: Record<string, unknown>;
  amount?: number | null;
  /** Tekst i stedet for et beloeb (fx "op til 16.000 CZ$"). */
  display?: { key: string; params?: Record<string, unknown> };
  /** "race" = loebets navn (moerk), "rider" = rytter under loebet (indrykket). */
  level?: "race" | "rider";
  note?: { key: string; params?: Record<string, unknown> };
}

export type LedgerLineId = "sponsor" | "prize" | "riderSalary" | "staffSalary" | "running" | "divisionAdjustment";

export interface LedgerLine {
  id: LedgerLineId;
  label: string;
  /** null = intet tal at vise; saa staar `valueText` i stedet (aldrig 0 eller et gaet). */
  amount: number | null;
  valueText?: string;
  details: DetailRow[];
  /** Kort tekst ved siden af navnet (fx "Ikke valgt endnu"), en i18n-noegle. */
  badge?: string;
}

export interface Ledger {
  lines: LedgerLine[];
  total: number | null;
  range: { low: number; high: number } | null;
  tier: "green" | "yellow" | "red" | null;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Drift = upkeep + facilitets-upkeep + akademi. Kun en linje, naar summen ikke er 0 (B1). */
function runningLine(parts: Array<{ label: string; amount: number }>): LedgerLine | null {
  const shown = parts.filter((p) => p.amount !== 0);
  const amount = shown.reduce((sum, p) => sum + p.amount, 0);
  if (amount === 0) return null;
  return {
    id: "running",
    label: "finance:ledger.running",
    amount,
    details: shown.map((p) => ({ key: p.label, label: p.label, amount: p.amount })),
  };
}

export interface PrizeBreakdownRider {
  rider_id?: string | null;
  rider_name: string;
  rank?: number | null;
  amount: number;
}

export interface PrizeBreakdown {
  stages?: Array<{ stage_number: number; amount: number; riders?: PrizeBreakdownRider[] }>;
  classifications?: Array<{ classification: string; amount: number; riders?: PrizeBreakdownRider[] }>;
  team_bonus?: { amount: number } | null;
}

export interface PrizeRow {
  id: string;
  race_id?: string | null;
  race_name?: string | null;
  description?: string | null;
  amount: number;
  prize_breakdown?: PrizeBreakdown | null;
}

/** Rytterlinjerne under et loeb (samme opdeling som Dashboardets loebsrapport, #4697). */
function riderRows(raceKey: string, breakdown: PrizeBreakdown | null | undefined): DetailRow[] {
  if (!breakdown) return [];
  const rows: Array<DetailRow & { sortAmount: number }> = [];
  for (const stage of breakdown.stages ?? []) {
    for (const [i, r] of (stage.riders ?? []).entries()) {
      const won = r.rank === 1;
      rows.push({
        key: `${raceKey}-s${stage.stage_number}-${r.rider_id ?? i}`,
        label: won ? "finance:ledger.prize.stageWin" : "finance:ledger.prize.stagePlace",
        params: { rider: r.rider_name, rank: r.rank ?? "", stage: stage.stage_number },
        amount: num(r.amount),
        level: "rider",
        sortAmount: num(r.amount),
      });
    }
  }
  for (const group of breakdown.classifications ?? []) {
    for (const [i, r] of (group.riders ?? []).entries()) {
      rows.push({
        key: `${raceKey}-c${group.classification}-${r.rider_id ?? i}`,
        label: "finance:ledger.prize.classificationPlace",
        params: { rider: r.rider_name, rank: r.rank ?? "", classificationKey: `races:detail.classification.${group.classification}` },
        amount: num(r.amount),
        level: "rider",
        sortAmount: num(r.amount),
      });
    }
  }
  if (breakdown.team_bonus && num(breakdown.team_bonus.amount) > 0) {
    rows.push({
      key: `${raceKey}-team`,
      label: "dashboard:cards.myResult.breakdown.teamBonus",
      amount: num(breakdown.team_bonus.amount),
      level: "rider",
      sortAmount: num(breakdown.team_bonus.amount),
    });
  }
  return rows.sort((a, b) => b.sortAmount - a.sortAmount).map(({ sortAmount: _drop, ...row }) => row);
}

/**
 * Loebspraemierne pr. loeb (stoerst foerst), med rytterne under hvert loeb.
 * Kun posteringer med et loeb: bonusser uden loeb (fx bestyrelsens) hoerer ikke
 * til praemielinjen. Er `lineTotal` givet, og loebene ikke giver hele linjen,
 * faar resten (divisionsbonussen ved saesonslut, #4025) sin egen raekke.
 */
export function prizeDetails(rows: PrizeRow[] | null | undefined, lineTotal?: number | null): DetailRow[] {
  const byRace = new Map<string, { name: string | null; amount: number; breakdowns: PrizeBreakdown[] }>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row.race_id) continue;
    const key = row.race_id;
    const entry = byRace.get(key) ?? { name: row.race_name ?? row.description ?? null, amount: 0, breakdowns: [] };
    entry.amount += num(row.amount);
    if (row.prize_breakdown) entry.breakdowns.push(row.prize_breakdown);
    byRace.set(key, entry);
  }
  const raceSum = [...byRace.values()].reduce((sum, race) => sum + race.amount, 0);
  const rest = isNum(lineTotal) ? lineTotal - raceSum : 0;
  const races = [...byRace.entries()]
    .sort((a, b) => b[1].amount - a[1].amount)
    .flatMap(([key, race]) => [
      {
        key,
        label: race.name ? "" : "finance:prizeList.fallbackName",
        ...(race.name ? { rawLabel: race.name } : {}),
        amount: race.amount,
        level: "race" as const,
      },
      ...race.breakdowns.flatMap((b, i) => riderRows(`${key}-${i}`, b)),
    ]);
  return rest !== 0
    ? [...races, { key: "divisionBonus", label: "finance:report.reasonCode.season_end_division_bonus", amount: rest, level: "race" as const }]
    : races;
}

export interface SeasonSwitch {
  season?: { current_number?: number | null; next_number?: number | null } | null;
  s2?: Record<string, unknown> | null;
  settlement?: { ending_balance?: number | null; transition_at?: string | null; complete?: boolean | null } | null;
}

/** Denne saeson: hvad der er krediteret og trukket indtil nu. */
export function thisSeasonLedger(seasonSwitch: SeasonSwitch | null | undefined, prizeRows: PrizeRow[] | null | undefined): Ledger | null {
  const s2 = seasonSwitch?.s2;
  if (!s2) return null;
  const sponsorStart = num(s2.sponsor_season_start);
  const inSeason = num(s2.sponsor_in_season_bonus);
  const board = s2.sponsor_board_effect as { contractBase?: number; bonus?: number; pct?: number } | null | undefined;

  const sponsorDetails: DetailRow[] = board && isNum(board.contractBase)
    ? [
        { key: "guarantee", label: "dashboard:forecast.row.sponsor", amount: board.contractBase },
        ...(isNum(board.bonus) && board.bonus !== 0
          ? [{
              key: "board",
              label: board.bonus > 0 ? "dashboard:forecast.row.boardBonus" : "dashboard:forecast.row.boardCut",
              params: { pct: Math.abs(num(board.pct)) },
              amount: board.bonus,
            }]
          : []),
      ]
    : [{ key: "start", label: "dashboard:forecast.row.sponsor", amount: sponsorStart }];
  if (inSeason !== 0) {
    sponsorDetails.push({ key: "inSeason", label: "dashboard:forecast.row.sponsorInSeasonBonus", amount: inSeason });
  }

  const lines: LedgerLine[] = [
    { id: "sponsor", label: "finance:ledger.sponsor.label", amount: sponsorStart + inSeason, details: sponsorDetails },
    { id: "prize", label: "finance:ledger.prize.label", amount: num(s2.prize), details: prizeDetails(prizeRows, num(s2.prize)) },
    // #4025: den bogfoerte rytterloen (salary_booked), aldrig kontrakternes
    // loen (s2.salary). null = intet bogfoert: ingen tal, men teksten, der siger det.
    isNum(s2.salary_booked)
      ? { id: "riderSalary", label: "finance:ledger.riderSalary", amount: s2.salary_booked as number, details: [] }
      : { id: "riderSalary", label: "finance:ledger.riderSalary", amount: null, valueText: "dashboard:forecast.chip.noWagesBooked", details: [] },
    { id: "staffSalary", label: "finance:ledger.staffSalary", amount: num(s2.staff_salary), details: [] },
  ];
  const running = runningLine([
    { label: "dashboard:forecast.row.upkeep", amount: num(s2.upkeep) },
    { label: "dashboard:forecast.row.facilityUpkeep", amount: num(s2.facility_upkeep) },
    { label: "dashboard:forecast.row.academyDrift", amount: num(s2.academy_drift) },
  ]);
  if (running) lines.push(running);
  // Divisions-tillaegget taeller med i summen; staar det her, gaar linjerne op i totalen.
  const divisionAdjustment = num(s2.division_adjustment);
  if (divisionAdjustment !== 0) {
    lines.push({ id: "divisionAdjustment", label: "finance:transactions.type.division_adjustment", amount: divisionAdjustment, details: [] });
  }

  // "I alt til i dag" laeses af feltet (finance-report: total_to_date,
  // season-switch-preview: net_to_date); mangler det, staar linjen ikke.
  const totalField = isNum(s2.total_to_date) ? s2.total_to_date : s2.net_to_date;
  const total = isNum(totalField) ? (totalField as number) : null;
  return { lines, total, range: null, tier: null };
}

export interface Forecast {
  projected_sponsor?: number | null;
  projected_sponsor_base?: number | null;
  projected_sponsor_variable?: number | null;
  projected_prize?: number | null;
  prize_low?: number | null;
  prize_high?: number | null;
  projected_salary?: number | null;
  projected_staff_salary?: number | null;
  projected_upkeep?: number | null;
  projected_facility_upkeep?: number | null;
  projected_academy_drift?: number | null;
  projected_division_adjustment?: number | null;
  projected_net?: number | null;
  confidence_low?: number | null;
  confidence_high?: number | null;
  risk_tier?: string | null;
  inputs?: {
    sponsor_breakdown?: { mode?: string; base?: number; variable?: number; sponsor_name?: string } | null;
    sponsor_source?: string | null;
    board_modifier?: number | null;
    sponsor_stage_pool?: number | null;
    salary_basis?: string | null;
    prize_basis?: string | null;
  } | null;
}

/** Naeste saeson: prognosen fra /api/me/finance-forecast (foerste saeson). */
export function nextSeasonLedger(forecast: Forecast | null | undefined, nextNumber: number | null | undefined): Ledger | null {
  if (!forecast || !isNum(forecast.projected_net)) return null;
  const inputs = forecast.inputs ?? {};
  const breakdown = inputs.sponsor_breakdown ?? null;
  const contractMode = breakdown?.mode === "contract" && inputs.sponsor_source != null;
  const sponsorTotal = isNum(forecast.projected_sponsor)
    ? forecast.projected_sponsor
    : num(forecast.projected_sponsor_base) + num(forecast.projected_sponsor_variable);

  const sponsorDetails: DetailRow[] = [];
  if (contractMode) {
    const grossBase = num(breakdown?.base);
    const boardMod = Number(inputs.board_modifier);
    const boardAmount = Number.isFinite(boardMod) ? Math.round(grossBase * boardMod) - grossBase : 0;
    const boardPct = Number.isFinite(boardMod) ? Math.round((boardMod - 1) * 100) : 0;
    const pullout = num(forecast.projected_sponsor_base) - grossBase - boardAmount;
    // Ingen aftale valgt: regnet med den aftale, man faar, hvis man ikke vaelger
    // (som den gamle prognose), aldrig "Kontraktens garanti".
    const notChosen = inputs.sponsor_source === "default";
    sponsorDetails.push({
      key: "guarantee",
      label: "dashboard:forecast.row.sponsor",
      amount: grossBase,
      note: {
        key: notChosen ? "dashboard:forecast.sponsorDetail.defaultDeal" : "dashboard:forecast.sponsorDetail.contractShort",
        params: { sponsor: breakdown?.sponsor_name ?? "" },
      },
    });
    if (boardAmount !== 0) {
      sponsorDetails.push({
        key: "board",
        label: boardPct >= 0 ? "dashboard:forecast.row.boardBonus" : "dashboard:forecast.row.boardCut",
        params: { pct: Math.abs(boardPct) },
        amount: boardAmount,
        note: { key: "dashboard:forecast.sponsorDetail.boardBonus" },
      });
    }
    if (pullout !== 0) sponsorDetails.push({ key: "pullout", label: "dashboard:forecast.row.sponsorPullout", amount: pullout });
    // #7928 Q13: etapepengene ved alle etaper, ikke talt med. Uden valgt sponsor intet tal.
    const stagePool = num(inputs.sponsor_stage_pool);
    if (notChosen) {
      sponsorDetails.push({ key: "stages", label: "dashboard:forecast.row.sponsorStages", note: { key: "dashboard:forecast.sponsorDetail.stagesChoose" } });
    } else if (stagePool > 0) {
      sponsorDetails.push({
        key: "stages",
        label: "dashboard:forecast.row.sponsorStages",
        display: { key: "dashboard:forecast.sponsorDetail.stagesUpToValue", params: { amount: stagePool } },
        note: { key: "dashboard:forecast.sponsorDetail.stagesUpTo" },
      });
    }
  } else {
    sponsorDetails.push({ key: "base", label: "dashboard:forecast.row.sponsorBase", amount: num(forecast.projected_sponsor_base) });
    if (num(forecast.projected_sponsor_variable) !== 0) {
      sponsorDetails.push({ key: "variable", label: "dashboard:forecast.row.sponsorVariable", amount: num(forecast.projected_sponsor_variable) });
    }
  }

  // Som foer: de loebende bonusser er ikke med i naeste saeson, og det staar der.
  sponsorDetails.push({ key: "inSeason", label: "dashboard:forecast.row.sponsorInSeasonBonus", note: { key: "dashboard:forecast.sponsorDetail.inSeasonBonus" } });

  const prizeNote = inputs.prize_basis === "realized_season_floor"
    ? "dashboard:forecast.prizeDetail.realizedFloor"
    : "dashboard:forecast.prizeDetail.divisionInterval";
  const lines: LedgerLine[] = [
    {
      id: "sponsor",
      label: "finance:ledger.sponsor.label",
      amount: sponsorTotal,
      details: sponsorDetails,
      // Er ingen aftale valgt, regnes med den sikre aftale; det staar ved siden af.
      ...(inputs.sponsor_source === "default" ? { badge: "dashboard:forecast.sponsorDetail.notChosen" } : {}),
    },
    {
      id: "prize",
      label: "finance:ledger.prize.estimate",
      amount: num(forecast.projected_prize),
      details: isNum(forecast.prize_low) && isNum(forecast.prize_high)
        ? [{
            key: "range",
            label: "finance:ledger.range",
            params: { low: forecast.prize_low, high: forecast.prize_high },
            note: { key: prizeNote },
          }]
        : [],
    },
    {
      id: "riderSalary",
      label: "finance:ledger.riderSalary",
      amount: num(forecast.projected_salary),
      details: [{ key: "basis", label: "", note: { key: "dashboard:forecast.salaryDetail.seasonSwitch", params: { next: nextNumber ?? "" } } }],
    },
    { id: "staffSalary", label: "finance:ledger.staffSalary", amount: num(forecast.projected_staff_salary), details: [] },
  ];
  const running = runningLine([
    { label: "dashboard:forecast.row.upkeep", amount: num(forecast.projected_upkeep) },
    { label: "dashboard:forecast.row.facilityUpkeep", amount: num(forecast.projected_facility_upkeep) },
    { label: "dashboard:forecast.row.academyDrift", amount: num(forecast.projected_academy_drift) },
  ]);
  if (running) lines.push(running);
  // Prognosens divisions-tillaeg indgaar i projected_net; uden linjen gaar tallene ikke op.
  const divisionAdjustment = num(forecast.projected_division_adjustment);
  if (divisionAdjustment !== 0) {
    lines.push({ id: "divisionAdjustment", label: "finance:transactions.type.division_adjustment", amount: divisionAdjustment, details: [] });
  }

  const tier = forecast.risk_tier === "green" || forecast.risk_tier === "yellow" || forecast.risk_tier === "red"
    ? forecast.risk_tier
    : null;
  return {
    lines,
    total: forecast.projected_net as number,
    range: isNum(forecast.confidence_low) && isNum(forecast.confidence_high)
      ? { low: forecast.confidence_low, high: forecast.confidence_high }
      : null,
    tier,
  };
}

/**
 * "Efter saesonskiftet": dato og tal laeses af felterne; mangler et af dem, ingen
 * linje. Tallet vises foerst, naar trin 1 har rettet det og sender
 * `settlement.complete === true` (primaer session 17/12); ellers ingen linje.
 */
export function afterSwitch(seasonSwitch: SeasonSwitch | null | undefined): { at: string; balance: number } | null {
  if (seasonSwitch?.settlement?.complete !== true) return null;
  const at = seasonSwitch.settlement.transition_at;
  const balance = seasonSwitch.settlement.ending_balance;
  if (typeof at !== "string" || !Number.isFinite(Date.parse(at)) || !isNum(balance)) return null;
  return { at, balance };
}
