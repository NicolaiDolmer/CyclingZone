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

/** Et beloeb som tal; null, tom tekst og andet end tal giver NaN, aldrig 0 (kontrol 17/12). */
function amountOf(value: unknown): number {
  if (value == null || value === "") return Number.NaN;
  const n = Number(value);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Posteringer med samme tidsstempel laegges i den raekkefoelge, deres saldoer
 * kaeder: saldoen foer (after_balance minus beloebet) er den forriges saldo efter.
 * Kan raekkefoelgen ikke findes, beholdes den hentede raekkefoelge.
 */
function chainTies(rows: FinanceTx[]): FinanceTx[] {
  const out: FinanceTx[] = [];
  let i = 0;
  while (i < rows.length) {
    let j = i + 1;
    while (j < rows.length && timeOf(rows[j]) === timeOf(rows[i])) j++;
    const group = rows.slice(i, j);
    if (group.length > 1) {
      const left = [...group];
      const ordered: FinanceTx[] = [];
      let prev = out.length > 0 ? out[out.length - 1].after_balance : undefined;
      const beforeOf = (tx: FinanceTx) => (isNum(tx.after_balance) ? Math.round(tx.after_balance - amountOf(tx.amount)) : Number.NaN);
      while (left.length > 0) {
        let k = left.findIndex((tx) => isNum(prev) && beforeOf(tx) === Math.round(prev));
        // Uden en forrige saldo (fx ankeret foer doegnet, kontrol af f28a0093) starter
        // kaeden med den postering, hvis saldo foer ikke er en anden i gruppens saldo efter.
        if (k < 0) {
          k = left.findIndex((tx) => !left.some((o) => o !== tx && isNum(o.after_balance)
            && Math.round(o.after_balance) === beforeOf(tx)));
        }
        const next = left.splice(k >= 0 ? k : 0, 1)[0];
        ordered.push(next);
        prev = next.after_balance;
      }
      out.push(...ordered);
    } else {
      out.push(group[0]);
    }
    i = j;
  }
  return out;
}

/** Posteringerne i tidsorden (aeldste foerst); raekker uden gyldig tid falder fra. */
function chronological(txs: FinanceTx[] | null | undefined): FinanceTx[] {
  return (Array.isArray(txs) ? txs : [])
    .map((tx, index) => ({ tx, index, at: timeOf(tx) }))
    .filter((row) => Number.isFinite(row.at))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map((row) => row.tx);
}

/** Som chronological, men posteringer med samme tidsstempel kaedes (Seneste doegn). */
function chained(txs: FinanceTx[] | null | undefined): FinanceTx[] {
  return chainTies(chronological(txs));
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
 * "Seneste doegn": regnes kun af posteringerne selv, aldrig af holdets saldo, der
 * er hentet paa et andet tidspunkt (kontrol 17/12: en aeldre saldo og en nyere
 * postering paa +50 gav 0). Saldoen efter den seneste postering foer doegnet plus
 * doegnets posteringer skal give saldoen efter doegnets sidste postering. Gaar
 * kaeden ikke op, eller mangler et tal, vises linjen ikke (null). Listen skal
 * rumme doegnets posteringer fra alle saesoner plus den seneste postering foer
 * doegnet (siden henter dem for sig, kontrol 17/12).
 */
export function lastDayChange(
  txs: FinanceTx[] | null | undefined,
  nowMs: number,
): LastDay | null {
  const cutoff = nowMs - DAY_MS;
  // Posteringer efter det valgte tidspunkt hoerer ikke til doegnet (kontrol af f28a0093).
  const ordered = chained(txs).filter((tx) => timeOf(tx) <= nowMs);
  const older = ordered.filter((tx) => timeOf(tx) <= cutoff);
  const recent = ordered.filter((tx) => timeOf(tx) > cutoff);
  if (recent.length === 0 || older.length === 0) return null;
  // Ankeret (kontrol af f28a0093): blandt posteringerne paa det seneste tidspunkt foer
  // doegnet er det den, hvis saldo efter er doegnets startsaldo. Findes ingen saadan,
  // bruges kaedens sidste, og regnestykket nedenfor afgoer, om linjen staar.
  const tailAt = timeOf(older[older.length - 1]);
  const tail = older.filter((tx) => timeOf(tx) === tailAt);
  const first = recent[0];
  const start = isNum(first.after_balance) ? Math.round(first.after_balance - amountOf(first.amount)) : Number.NaN;
  const anchor = tail.find((tx) => isNum(tx.after_balance) && Math.round(tx.after_balance) === start)
    ?? older[older.length - 1];
  const before = anchor.after_balance;
  const after = recent[recent.length - 1].after_balance;
  if (!isNum(before) || !isNum(after)) return null;
  let sum = 0;
  for (const tx of recent) {
    const amount = amountOf(tx.amount);
    if (!Number.isFinite(amount)) return null;
    sum += amount;
  }
  if (Math.round(before + sum) !== Math.round(after)) return null;
  return { delta: after - before, postings: recent.reverse() };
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
  /** null = intet tal at vise: belobsfeltet viser en streg, og `valueText` (en forklaring) staar under navnet (aldrig 0 eller et gaet). */
  amount: number | null;
  valueText?: string;
  details: DetailRow[];
  /** Kort tekst ved siden af navnet (fx "Ikke valgt endnu"), en i18n-noegle. */
  badge?: string;
}

export interface Ledger {
  /** Saesonens nummer, saa begge saesoner staar med nummer (som foer). null = ukendt. */
  seasonNumber: number | null;
  lines: LedgerLine[];
  total: number | null;
  /** Naeste saeson: summen findes, men serveren kender den ikke (#9526); vises som en streg. */
  totalUnknown?: boolean;
  range: { low: number; high: number } | null;
  tier: "green" | "yellow" | "red" | null;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Et tal eller null: serveren kender det ikke (vises som en streg, aldrig 0). */
function known(value: unknown): number | null {
  return isNum(value) ? value : null;
}

/**
 * Drift = upkeep + facilitets-upkeep + akademi. Kun en linje, naar summen ikke er 0 (B1).
 * Kendes en del ikke (null), staar linjen med en streg, og delen staar med en streg.
 */
function runningLine(parts: Array<{ label: string; amount: number | null }>): LedgerLine | null {
  if (parts.some((p) => p.amount === null)) {
    return {
      id: "running",
      label: "finance:ledger.running",
      amount: null,
      details: parts
        .filter((p) => p.amount !== 0)
        .map((p) => ({ key: p.label, label: p.label, amount: p.amount })),
    };
  }
  const shown = parts.filter((p): p is { label: string; amount: number } => p.amount !== 0 && p.amount !== null);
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

/** Full classification names owned by the finance page (owner: no abbreviations such as "GC"). */
const FINANCE_CLASSIFICATIONS = new Set(["gc", "points", "mountain", "young", "team"]);
function classificationKey(code: string): string {
  return FINANCE_CLASSIFICATIONS.has(code)
    ? `finance:ledger.prize.classification.${code}`
    : `races:detail.classification.${code}`;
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
        amount: amountOf(r.amount),
        level: "rider",
        sortAmount: amountOf(r.amount),
      });
    }
  }
  for (const group of breakdown.classifications ?? []) {
    for (const [i, r] of (group.riders ?? []).entries()) {
      rows.push({
        key: `${raceKey}-c${group.classification}-${r.rider_id ?? i}`,
        label: "finance:ledger.prize.classificationPlace",
        params: { rider: r.rider_name, rank: r.rank ?? "", classificationKey: classificationKey(group.classification) },
        amount: amountOf(r.amount),
        level: "rider",
        sortAmount: amountOf(r.amount),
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

function reconciled(rows: DetailRow[], paid: number): DetailRow[] {
  if (rows.length === 0) return rows;
  const sum = rows.reduce((acc, row) => acc + (isNum(row.amount) ? row.amount : Number.NaN), 0);
  return Number.isFinite(sum) && Math.round(sum) === Math.round(paid) ? rows : [];
}

/** De to aarsagskoder, saesonens praemielinje (s2.prize) taeller (seasonSwitchPreview.js). */
export const PRIZE_LINE_REASON_CODES = ["race_prize_payout", "season_end_division_bonus"] as const;

/**
 * Praemielinjens udfoldning for denne saeson, bygget af saesonens egne posteringer
 * med PRAECIS de aarsagskoder, linjen taeller (kontrol 17/12): loebspraemierne pr.
 * loeb (stoerst foerst) med rytterne under, og divisionsbonussen ved saesonslut som
 * egen raekke. Navne og rytteropdeling hentes fra finance-report (`prizeRows`), een
 * gang pr. loeb. Giver posteringerne ikke linjens tal (fx ikke hentet endnu), vises
 * ingen udfoldning; der regnes aldrig en rest ud.
 */
export function prizeDetails(
  seasonTxs: FinanceTx[] | null | undefined,
  prizeRows: PrizeRow[] | null | undefined,
  lineTotal: number,
): DetailRow[] {
  const codes = new Set<string>(PRIZE_LINE_REASON_CODES);
  const txs = (Array.isArray(seasonTxs) ? seasonTxs : []).filter((tx) => codes.has(String(tx.reason_code ?? "")));
  const sum = txs.reduce((acc, tx) => acc + amountOf(tx.amount), 0);
  if (txs.length === 0 || Math.round(sum) !== Math.round(lineTotal)) return [];

  const info = new Map<string, { name: string | null; breakdown: PrizeBreakdown | null }>();
  for (const row of Array.isArray(prizeRows) ? prizeRows : []) {
    if (!row.race_id) continue;
    const known = info.get(row.race_id);
    info.set(row.race_id, {
      name: known?.name ?? row.race_name ?? null,
      breakdown: known?.breakdown ?? row.prize_breakdown ?? null,
    });
  }

  const byRace = new Map<string, number>();
  let divisionBonus = 0;
  for (const tx of txs) {
    if (tx.reason_code === "season_end_division_bonus") {
      divisionBonus += num(tx.amount);
    } else {
      const key = tx.race_id ?? "";
      byRace.set(key, (byRace.get(key) ?? 0) + num(tx.amount));
    }
  }
  const rows: DetailRow[] = [...byRace.entries()]
    .sort((a, b) => b[1] - a[1])
    .flatMap(([raceId, amount]) => {
      const race = raceId ? info.get(raceId) : undefined;
      const key = raceId || "no-race";
      return [
        {
          key,
          label: race?.name ? "" : "finance:prizeList.fallbackName",
          ...(race?.name ? { rawLabel: race.name } : {}),
          amount,
          level: "race" as const,
        },
        // Rytternes beloeb vises kun, naar de giver det udbetalte (kontrol 17/12);
        // ellers staar kun loebets sum.
        ...reconciled(riderRows(key, race?.breakdown), amount),
      ];
    });
  if (divisionBonus !== 0) {
    rows.push({ key: "divisionBonus", label: "finance:report.reasonCode.season_end_division_bonus", amount: divisionBonus, level: "race" });
  }
  return rows;
}

export interface SeasonSwitch {
  season?: { current_number?: number | null; next_number?: number | null } | null;
  s2?: Record<string, unknown> | null;
  settlement?: { ending_balance?: number | null; transition_at?: string | null; complete?: boolean | null } | null;
}

/** Prognosens felter om driften (inputs), som begge saesoner bruger til navn og regnestykke. */
export interface UpkeepInputs {
  upkeep_model?: string | null;
  upkeep_per_race_day?: number | null;
  upkeep_race_days?: number | null;
  no_upkeep?: boolean | null;
}

/** "Rejse og personale" naar driften traekkes pr. loebsdag, ellers "Driftsudgift for divisionen" (som foer). */
function upkeepLabel(inputs: UpkeepInputs | null | undefined): string {
  return inputs?.upkeep_model === "per_race_day" ? "dashboard:forecast.row.travelStaff" : "dashboard:forecast.row.upkeep";
}

/** Denne saeson: hvad der er krediteret og trukket indtil nu. */
export function thisSeasonLedger(
  seasonSwitch: SeasonSwitch | null | undefined,
  prizeRows: PrizeRow[] | null | undefined,
  seasonTxs?: FinanceTx[] | null,
  upkeepInputs?: UpkeepInputs | null,
): Ledger | null {
  const s2 = seasonSwitch?.s2;
  if (!s2) return null;
  // Kontrol af e4c14870: uden aktiv saeson (eller naar saesonopslaget fejler) regner
  // serveren paa nul posteringer, saa alle tal bliver 0 og "Ingen loen bogfoert".
  // Kendes saesonen ikke, er tallene ukendte: streger, ingen forklaring, ingen total.
  const current = seasonSwitch?.season?.current_number;
  if (!isNum(current)) {
    const unknownLine = (id: LedgerLineId, label: string): LedgerLine => ({ id, label, amount: null, details: [] });
    return {
      seasonNumber: null,
      lines: [
        unknownLine("sponsor", "finance:ledger.sponsor.label"),
        unknownLine("prize", "finance:ledger.prize.label"),
        unknownLine("riderSalary", "finance:ledger.riderSalary"),
        unknownLine("staffSalary", "finance:ledger.staffSalary"),
      ],
      total: null,
      totalUnknown: true,
      range: null,
      tier: null,
    };
  }
  const sponsorStart = known(s2.sponsor_season_start);
  const inSeason = s2.sponsor_in_season_bonus === undefined ? 0 : known(s2.sponsor_in_season_bonus);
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
    {
      id: "sponsor",
      label: "finance:ledger.sponsor.label",
      amount: sponsorStart !== null && inSeason !== null ? sponsorStart + inSeason : null,
      details: sponsorDetails,
    },
    {
      id: "prize",
      label: "finance:ledger.prize.label",
      amount: known(s2.prize),
      details: isNum(s2.prize) ? prizeDetails(seasonTxs, prizeRows, s2.prize) : [],
    },
    // #4025: den bogfoerte rytterloen (salary_booked), aldrig kontrakternes
    // loen (s2.salary). null = intet bogfoert: ingen tal, men teksten, der siger det.
    // Kontrakternes loen for den nuvaerende trup stod foer paa siden; den staar i
    // udfoldningen under sit eget navn, saa den aldrig ligner det bogfoerte.
    {
      id: "riderSalary",
      label: "finance:ledger.riderSalary",
      ...(isNum(s2.salary_booked)
        ? { amount: s2.salary_booked as number }
        : { amount: null, valueText: "dashboard:forecast.chip.noWagesBooked" }),
      details: isNum(s2.salary) && s2.salary !== 0
        ? [{ key: "contracts", label: "finance:ledger.contractSalary", amount: s2.salary as number }]
        : [],
    },
    { id: "staffSalary", label: "finance:ledger.staffSalary", amount: known(s2.staff_salary), details: [] },
  ];
  const running = runningLine([
    { label: upkeepLabel(upkeepInputs), amount: known(s2.upkeep) },
    { label: "dashboard:forecast.row.facilityUpkeep", amount: known(s2.facility_upkeep) },
    { label: "dashboard:forecast.row.academyDrift", amount: known(s2.academy_drift) },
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
  return { seasonNumber: current, lines, total, range: null, tier: null };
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
  /** Stab og faciliteter samlet (stabens loen plus facilitets-upkeep), som mains prognose viste. */
  projected_staff_facilities?: number | null;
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
    /** #9526: true = sponsoren kendes ikke; sponsor, divisionstillaeg, netto, interval og risiko er null. */
    sponsor_unavailable?: boolean | null;
  } & UpkeepInputs | null;
}

/** Naeste saeson: prognosen fra /api/me/finance-forecast (foerste saeson). */
export function nextSeasonLedger(forecast: Forecast | null | undefined, nextNumber: number | null | undefined): Ledger | null {
  if (!forecast) return null;
  const inputs = forecast.inputs ?? {};
  // #9526: kendes sponsoren ikke, staar linjerne stadig, og de ukendte tal er en streg.
  const sponsorUnknown = inputs.sponsor_unavailable === true;
  if (!isNum(forecast.projected_net) && !sponsorUnknown) return null;
  const breakdown = inputs.sponsor_breakdown ?? null;
  const contractMode = breakdown?.mode === "contract" && inputs.sponsor_source != null;
  const sponsorTotal = isNum(forecast.projected_sponsor)
    ? forecast.projected_sponsor
    : isNum(forecast.projected_sponsor_base) || isNum(forecast.projected_sponsor_variable)
      ? num(forecast.projected_sponsor_base) + num(forecast.projected_sponsor_variable)
      : null;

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
    sponsorUnknown || !isNum(sponsorTotal)
      ? { id: "sponsor", label: "finance:ledger.sponsor.label", amount: null, details: [] }
      : {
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
      amount: known(forecast.projected_prize),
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
      amount: known(forecast.projected_salary),
      details: [{ key: "basis", label: "", note: { key: "dashboard:forecast.salaryDetail.seasonSwitch", params: { next: nextNumber ?? "" } } }],
    },
    {
      id: "staffSalary",
      label: "finance:ledger.staffSalary",
      amount: known(forecast.projected_staff_salary),
      details: [],
    },
  ];
  const upkeepInputs = forecast.inputs ?? null;
  const running = runningLine([
    { label: upkeepLabel(upkeepInputs), amount: known(forecast.projected_upkeep) },
    { label: "dashboard:forecast.row.facilityUpkeep", amount: known(forecast.projected_facility_upkeep) },
    { label: "dashboard:forecast.row.academyDrift", amount: known(forecast.projected_academy_drift) },
  ]);
  if (running) {
    // Som foer: regnestykket bag driften (sats gange loebsdage), eller at divisionen bestemmer den.
    const upkeepRow = running.details.find((row) => row.label === upkeepLabel(upkeepInputs));
    if (upkeepRow) {
      upkeepRow.note = upkeepInputs?.upkeep_model === "per_race_day"
        ? {
            key: "dashboard:forecast.upkeepDetail.perRaceDay",
            params: { rate: num(upkeepInputs.upkeep_per_race_day), days: num(upkeepInputs.upkeep_race_days) },
          }
        : { key: "dashboard:forecast.upkeepDetail.byDivision" };
    }
    lines.push(running);
  }
  // Kontrol af d4382897 og 53618492: mains prognose viste stab og faciliteter samlet.
  // Summen staar under Drift, hvor faciliteterne staar, med en note om, at den ikke
  // laegges til igen. Er driften 0 (ingen Drift-linje), staar den under Loen til stab.
  if (isNum(forecast.projected_staff_facilities) && forecast.projected_staff_facilities !== 0) {
    const home = running ?? lines.find((line) => line.id === "staffSalary");
    home?.details.push({
      key: "staffFacilities",
      label: "dashboard:forecast.row.staffFacilities",
      amount: forecast.projected_staff_facilities,
      note: { key: "finance:ledger.staffFacilitiesNote" },
    });
  }
  // Prognosens divisions-tillaeg indgaar i projected_net; uden linjen gaar tallene ikke op.
  const divisionAdjustment = num(forecast.projected_division_adjustment);
  if (sponsorUnknown && !isNum(forecast.projected_division_adjustment)) {
    lines.push({ id: "divisionAdjustment", label: "finance:transactions.type.division_adjustment", amount: null, details: [] });
  } else if (divisionAdjustment !== 0) {
    lines.push({ id: "divisionAdjustment", label: "finance:transactions.type.division_adjustment", amount: divisionAdjustment, details: [] });
  }

  const tier = forecast.risk_tier === "green" || forecast.risk_tier === "yellow" || forecast.risk_tier === "red"
    ? forecast.risk_tier
    : null;
  return {
    seasonNumber: isNum(nextNumber) ? nextNumber : null,
    lines,
    total: isNum(forecast.projected_net) ? forecast.projected_net : null,
    totalUnknown: !isNum(forecast.projected_net),
    range: isNum(forecast.confidence_low) && isNum(forecast.confidence_high)
      ? { low: forecast.confidence_low, high: forecast.confidence_high }
      : null,
    tier,
  };
}


// ── Seneste loeb og loebstaelleren (kontrol af f28a0093) ─────────────────────

interface PrizeRowLike { race_id?: string | null; race_name?: string | null; created_at?: string | null; amount?: unknown }

/** Antal loeb i saesonens praemieposter: kun poster med et loeb, hvert loeb een gang (bonusposter uden loeb taeller ikke). */
export function raceCountOf(rows: PrizeRowLike[] | null | undefined): number {
  return new Set((rows ?? []).map((r) => r?.race_id).filter(Boolean)).size;
}

export interface LatestRace { raceId: string; name: string | null; amount: number | null }

/**
 * "Seneste loeb": loebet med den nyeste praemiepost, og hele loebets beloeb i
 * saesonen (alle dets poster), ikke kun den nyeste post. Er et af loebets beloeb
 * ukendt, er summen ukendt (null).
 */
export function latestRace(rows: PrizeRowLike[] | null | undefined): LatestRace | null {
  const byRace = new Map<string, { at: number; name: string | null; amount: number | null }>();
  for (const row of rows ?? []) {
    if (!row?.race_id) continue;
    const at = Date.parse(String(row.created_at ?? ""));
    const amount = amountOf(row.amount);
    const entry = byRace.get(row.race_id) ?? { at: Number.NEGATIVE_INFINITY, name: null, amount: 0 };
    entry.at = Number.isFinite(at) ? Math.max(entry.at, at) : entry.at;
    entry.name = entry.name ?? row.race_name ?? null;
    entry.amount = entry.amount === null || !Number.isFinite(amount) ? null : entry.amount + amount;
    byRace.set(row.race_id, entry);
  }
  let best: LatestRace | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const [raceId, entry] of byRace) {
    if (best === null || entry.at > bestAt) {
      best = { raceId, name: entry.name, amount: entry.amount };
      bestAt = entry.at;
    }
  }
  return best;
}

/** Det apiFetch giver tilbage ved et 429 (eller stille backoff): `limited` og evt. `retryAt`. */
export interface LimitedResult {
  limited?: boolean;
  retryAt?: number | null;
}

/** Ventetid, naar 429 ikke giver et tidspunkt: en rolig pause, ikke et nyt kald med det samme. */
export const FORECAST_RETRY_FALLBACK_MS = 15_000;

/**
 * Kontrol af d4382897: et 429 fra prognosen er ikke en fejl. Siden venter, til apiFetch'
 * vindue er gaaet (`retryAt`), og spoerger saa igen. Ingen Proev igen-knap i mellemtiden,
 * saa der ikke kommer flere 429. Giver null, naar svaret ikke er begraenset.
 */
export function forecastRetryDelay(res: LimitedResult | null | undefined, now: number): number | null {
  if (!res?.limited) return null;
  const at = res.retryAt;
  // Kontrol af 53618492: et udloebet vindue (et nyt 429 uden Retry-After giver det gamle
  // tidspunkt tilbage) faar standardpausen, ellers kunne der komme et kald hvert 50. ms.
  if (typeof at === "number" && Number.isFinite(at) && at > now) return at - now + 50;
  return FORECAST_RETRY_FALLBACK_MS;
}

export interface ForecastRetry {
  /** Planlaegger et nyt forsoeg efter et 429. Giver false, naar svaret ikke er begraenset. */
  schedule: (res: LimitedResult | null | undefined, run: () => void) => boolean;
  /** Fjerner et planlagt forsoeg (et nyere opslag er paa vej). */
  cancel: () => void;
  /** Siden er vaek: intet planlagt forsoeg koerer, og et sent 429 planlaegger intet. */
  dispose: () => void;
  /** Siden er der (igen); StrictMode monterer to gange. */
  revive: () => void;
  isAlive: () => boolean;
}

/**
 * Kontrol af 53618492: styrer genforsoeget efter et 429, saa det kan lukkes helt ved
 * unmount. Uret og timerne kommer udefra, saa det kan proeves uden en browser.
 */
export function createForecastRetry(deps: {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}): ForecastRetry {
  let alive = true;
  let timer: unknown = null;
  const cancel = () => {
    if (timer != null) deps.clearTimer(timer);
    timer = null;
  };
  return {
    schedule(res, run) {
      const delay = forecastRetryDelay(res, deps.now());
      if (delay == null) return false;
      cancel();
      if (!alive) return true;
      timer = deps.setTimer(() => {
        timer = null;
        if (alive) run();
      }, delay);
      return true;
    },
    cancel,
    dispose() {
      alive = false;
      cancel();
    },
    revive() {
      alive = true;
    },
    isAlive: () => alive,
  };
}
