/**
 * Cycling Zone — Loan Engine
 * Håndterer lån: oprettelse, ratebetaling, nødlån ved manglende løn, sæsonrenter.
 *
 * Slice 07c: alle balance-mutationer går nu via increment_balance_with_audit-RPC
 * (database/2026-05-09-balance-rpc.sql) — atomic UPDATE+INSERT i én DB-transaktion
 * pr. team. Eliminerer lost-update-races mellem concurrent calls på samme team.
 */
import { computeWorstCaseCommitment } from "./auctionRules.ts";
import { notifyTeamOwner as notifyTeamOwnerShared } from "./notificationService.js";
import { incrementBalanceWithAudit } from "./balanceRpc.js";
import { isMissingColumnError } from "./missingColumnError.js";
import { readAll } from "./readAll.ts";
import {
  FINANCE_ACTOR_TYPE,
  FINANCE_REASON,
  FINANCE_RELATED_ENTITY,
} from "./economyConstants.js";
import { evaluateLoanGate, getTeamRaceDaysRun, readNewAccountGateConfig } from "./newAccountGates.js";
import { createSupabaseFetchWithRetry } from "./supabaseFetchRetry.js";

// #44: hent manager's worst-case commitment fra aktive auktioner (leading +
// proxies). Bruges af repayLoan + andre lån-paths så manageren ikke kan betale
// gæld med penge der er låst i bud.
async function fetchTeamCommitment(client, teamId) {
  if (!teamId) return 0;
  const [leadingRes, proxiesRes] = await Promise.all([
    client
      .from("auctions")
      .select("id, current_price")
      .in("status", ["active", "extended"])
      .eq("current_bidder_id", teamId),
    client
      .from("auction_proxy_bids")
      .select("auction_id, max_amount, auction:auction_id(status)")
      .eq("team_id", teamId),
  ]);

  const leadingAuctions = leadingRes.data || [];
  const allMyProxies = (proxiesRes.data || [])
    .filter((row) => ["active", "extended"].includes(row.auction?.status))
    .map((row) => ({ auction_id: row.auction_id, max_amount: row.max_amount }));

  return computeWorstCaseCommitment({ leadingAuctions, allMyProxies });
}

let defaultSupabaseClientPromise;

async function getDefaultSupabaseClient() {
  if (!defaultSupabaseClientPromise) {
    defaultSupabaseClientPromise = import("@supabase/supabase-js").then(({ createClient }) => (
      createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        global: { fetch: createSupabaseFetchWithRetry() }, // #7917
      })
    ));
  }

  return defaultSupabaseClientPromise;
}

// 07d Fase B / #240: Slå aktiv sæson op, så api-callsites til createLoan/repayLoan
// kan stamp'e season_id eksplicit i payload. DB-trigger fill_finance_tx_season()
// er en safety-net, men callsites skal være selv-dokumenterende.
// #2997: HELE denne fil er pengesti, så retningen er KAST. supabase-js kaster
// ikke selv — en fejlet læsning returnerer { data: null, error }, og uden
// `error` bundet bliver "kunne ikke læses" til en tom liste eller en nul-værdi
// der ligner et gyldigt svar: 0 i gæld (gældsloftet åbner), ingen låneprodukter,
// ingen sæson-stempling på finance_tx. Alle mutationerne herunder går gennem
// *_atomic-RPC'er der selv re-validerer under lås, så et kast i pre-flight
// fejler LUKKET uden delvis pengebevægelse.
async function fetchActiveSeasonId(client) {
  const { data, error } = await client
    .from("seasons")
    .select("id")
    .eq("status", "active")
    .order("number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load active season for loan stamping: ${error.message}`);
  return data?.id ?? null;
}

// ── Konfiguration ─────────────────────────────────────────────────────────────

export async function getLoanConfig(teamId, supabaseClient = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  const { data: team, error: teamError } = await client.from("teams").select("division").eq("id", teamId).single();
  if (teamError) throw new Error(`Could not load team ${teamId} for loan config: ${teamError.message}`);
  const { data: configs, error: configError } = await client.from("loan_config").select("*").eq("division", team.division);
  if (configError) throw new Error(`Could not load loan_config for division ${team.division}: ${configError.message}`);
  return configs || [];
}

export async function getTotalDebt(teamId, supabaseClient = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  // Kritisk: en tabt fejl her returnerer 0 i gæld, og så åbner gældsloftet i
  // createLoan for et hold der reelt allerede er ved loftet.
  const { data: loans, error } = await client
    .from("loans")
    .select("amount_remaining")
    .eq("team_id", teamId)
    .eq("status", "active");
  if (error) throw new Error(`Could not load active loans for team ${teamId}: ${error.message}`);
  return (loans || []).reduce((sum, l) => sum + l.amount_remaining, 0);
}

// ── Gebyr + max-lånbart (delt formel — #1012) ─────────────────────────────────
//
// computeLoanFee + computeMaxLoanPrincipal er den ENESTE kilde til gebyr- og
// loft-matematikken. Både createLoan/createEmergencyLoan (validering) og
// GET /api/finance/loans (UI'ets "max lånbart") bruger samme funktioner, så
// det viste max aldrig kan drifte fra serverens faktiske afvisningsgrænse.

export function computeLoanFee(principalAmount, originationFeePct) {
  return Math.round(principalAmount * (originationFeePct || 0));
}

/**
 * Max principal et hold kan låne lige nu, givet at gebyret lægges oveni gælden:
 * størst mulige P hvor currentDebt + P + computeLoanFee(P) <= debtCeiling.
 * Samme grænse som createLoans loft-tjek (inkl. Math.round-afrunding af gebyret).
 *
 * @returns {{ principal: number, fee: number, totalDebt: number, headroom: number }|null}
 *   null hvis der ikke er konfigureret et gældsloft (ubegrænset).
 */
export function computeMaxLoanPrincipal({ currentDebt, debtCeiling, originationFeePct }) {
  if (debtCeiling == null) return null;
  const headroom = Math.max(0, debtCeiling - (currentDebt || 0));
  const feePct = originationFeePct || 0;
  // Startgæt uden afrunding; justér derefter for Math.round i computeLoanFee.
  let principal = Math.max(0, Math.floor(headroom / (1 + feePct)));
  while (principal > 0 && principal + computeLoanFee(principal, feePct) > headroom) {
    principal -= 1;
  }
  while (principal + 1 + computeLoanFee(principal + 1, feePct) <= headroom) {
    principal += 1;
  }
  const fee = computeLoanFee(principal, feePct);
  return { principal, fee, totalDebt: principal + fee, headroom };
}

/**
 * Nødlånet ved sæsonskiftet, når lønnen mangler `amountNeeded` (#8966). Spejler
 * databasens create_emergency_loan_atomic i hele tal: den runder ned og kan derfor
 * give 1 mindre end computeMaxLoanPrincipal. Kun til visning; selve lånet udstedes
 * af databasen. Null = ingen plads under loftet.
 *
 * @param {{ configs: Array<{ loan_type: string, debt_ceiling?: number|null, origination_fee_pct?: number|null }>, currentDebt: number, amountNeeded: number }} args
 * @returns {{ principal: number, fee: number } | null}
 */
export function previewEmergencyLoan({ configs, currentDebt, amountNeeded }) {
  const config = configs.find((c) => c.loan_type === "emergency");
  if (!config) throw new Error("loan_config has no emergency row");
  const headroom = Math.max(0, (emergencyDebtCeiling(configs, config) ?? 0) - currentDebt);
  const scale = 1_000_000;
  const feeUnits = Math.round(Number(config.origination_fee_pct ?? 0) * scale);
  const principal = Math.min(amountNeeded, Math.floor((headroom * scale) / (scale + feeUnits)));
  return principal > 0 ? { principal, fee: Math.round((principal * feeUnits) / scale) } : null;
}

function emergencyDebtCeiling(configs, config) {
  return configs.find((c) => c.loan_type === "short")?.debt_ceiling
    ?? configs.find((c) => c.loan_type === "long")?.debt_ceiling
    ?? config.debt_ceiling;
}

// #3134 · ung-konto-lånespærre: bygger den strukturerede Error (samme
// { code, params }-kontrakt som debtCapReached/repayInsufficient) fra et
// evaluateLoanGate-afvisnings-resultat. Tre koder — én pr. hvilke betingelser
// der reelt er aktive — så hver i18n-skabelon kan være fuldt udfyldt uden at
// skulle håndtere null-params.
export function buildLoanGateError(gate) {
  const err = new Error(
    gate.reason === "raceDaysOnly"
      ? `New teams must run ${gate.minRaceDays} race day(s) before taking a loan (run so far: ${gate.raceDaysRun})`
      : gate.reason === "accountAgeOnly"
        ? `New teams must be ${gate.minAccountAgeDays} day(s) old before taking a loan (current age: ${gate.accountAgeDays} day(s))`
        : `New teams must run ${gate.minRaceDays} race day(s) or be ${gate.minAccountAgeDays} day(s) old before taking a loan (run so far: ${gate.raceDaysRun}, current age: ${gate.accountAgeDays} day(s))`,
  );
  err.code =
    gate.reason === "raceDaysOnly" ? "error.loanGateRaceDaysOnly"
    : gate.reason === "accountAgeOnly" ? "error.loanGateAccountAgeOnly"
    : "error.loanGateEither";
  err.params = {
    minRaceDays: gate.minRaceDays,
    minAccountAgeDays: gate.minAccountAgeDays,
    raceDaysRun: gate.raceDaysRun,
    accountAgeDays: gate.accountAgeDays,
  };
  return err;
}

// #4025 · Holdets ung-konto-lånespærre lige nu. Delt af createLoan og GET /finance/loans.
// 0/0-tærskler (default) skipper helt uden DB-opslag på team/race-dage.
// `now` er påkrævet (regel 16): ruten giver væguret, prøverne et fast ur.
export async function evaluateTeamLoanGate(teamId, client, now) {
  if (!(now instanceof Date)) throw new TypeError("evaluateTeamLoanGate: now must be a Date");
  const gateConfig = await readNewAccountGateConfig(client);
  if (!(gateConfig.loanMinRaceDays > 0 || gateConfig.loanMinAccountAgeDays > 0)) return { allowed: true };
  const { data: team, error: teamError } = await client.from("teams").select("created_at").eq("id", teamId).single();
  if (teamError) throw teamError;
  const raceDaysRun = await getTeamRaceDaysRun(client, teamId);
  return evaluateLoanGate({
    minRaceDays: gateConfig.loanMinRaceDays,
    minAccountAgeDays: gateConfig.loanMinAccountAgeDays,
    raceDaysRun,
    teamCreatedAt: team?.created_at,
    now,
  });
}

// ── Opret lån (manager-initieret: short eller long) ───────────────────────────

export async function createLoan(teamId, loanType, principalAmount, supabaseClient = null, auditCtx = null, now) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();

  // #3134 · ung-konto-lånespærre — tjekkes FØR config/RPC/insert, server-side,
  // ikke kun i UI. Kun manager-initierede lån gates; createEmergencyLoan
  // (automatisk nødlån ved manglende løndækning) er UDENFOR scope — en ny
  // konto skal stadig kunne betale sine ryttere.
  const gate = await evaluateTeamLoanGate(teamId, client, now);
  if (!gate.allowed) throw buildLoanGateError(gate);

  const configs = await getLoanConfig(teamId, client);
  const config = configs.find(c => c.loan_type === loanType);
  if (!config) throw new Error("Ugyldig låntype");

  const fee = computeLoanFee(principalAmount, config.origination_fee_pct);
  const totalOwed = principalAmount + fee;

  // Slice 07b · TOCTOU-fix: brug create_loan_atomic Postgres-RPC når tilgængelig.
  // RPC'en serialiserer concurrent calls på samme team_id via pg_advisory_xact_lock
  // og fanger ceiling-overskridelser i samme transaktion som INSERT'en.
  // Falder tilbage til app-niveau check hvis RPC ikke findes (legacy/test-mocks).
  let loan;
  if (typeof client.rpc === "function") {
    const { data: rpcLoan, error: rpcError } = await client.rpc("create_loan_atomic", {
      p_team_id: teamId,
      p_loan_type: loanType,
      p_principal: principalAmount,
      p_origination_fee: fee,
      p_interest_rate: config.interest_rate_pct,
      p_seasons: config.seasons,
      p_debt_ceiling: config.debt_ceiling,
    });
    if (rpcError) {
      if (rpcError.code === "check_violation" || /Gældsloft/.test(rpcError.message || "")) {
        {
        const err = new Error(`Debt cap of ${config.debt_ceiling} CZ$ reached for this division`);
        err.code = "error.debtCapReached";
        err.params = { ceiling: config.debt_ceiling };
        throw err;
      }
      }
      // PostgREST returnerer 404 (PGRST202) hvis funktionen mangler — fald tilbage.
      if (rpcError.code !== "PGRST202" && !/function .* does not exist/i.test(rpcError.message || "")) {
        throw rpcError;
      }
    } else if (rpcLoan) {
      loan = Array.isArray(rpcLoan) ? rpcLoan[0] : rpcLoan;
    }
  }

  if (!loan) {
    const currentDebt = await getTotalDebt(teamId, client);
    if (currentDebt + totalOwed > config.debt_ceiling) {
      {
        const err = new Error(`Debt cap of ${config.debt_ceiling} CZ$ reached for this division`);
        err.code = "error.debtCapReached";
        err.params = { ceiling: config.debt_ceiling };
        throw err;
      }
    }

    const { data: insertedLoan, error } = await client.from("loans").insert({
      team_id: teamId,
      loan_type: loanType,
      principal: principalAmount,
      origination_fee: fee,
      interest_rate: config.interest_rate_pct,
      seasons_total: config.seasons,
      seasons_remaining: config.seasons,
      amount_remaining: totalOwed,
      status: "active",
    }).select().single();

    if (error) throw error;
    loan = insertedLoan;
  }

  const activeSeasonId = await fetchActiveSeasonId(client);
  await incrementBalanceWithAudit(client, {
    teamId,
    delta: principalAmount,
    payload: {
      type: "loan_received",
      amount: principalAmount,
      description: null,
      season_id: activeSeasonId,
      actor_type: auditCtx?.actorType || FINANCE_ACTOR_TYPE.API,
      actor_id: auditCtx?.actorId || null,
      source_path: "loanEngine.createLoan",
      reason_code: FINANCE_REASON.LOAN_PRINCIPAL_RECEIVED,
      related_entity_type: FINANCE_RELATED_ENTITY.LOAN,
      related_entity_id: loan.id,
      metadata: {
        code: loanType === "short" ? "tx.loanReceivedShort" : "tx.loanReceivedLong",
        params: { fee },
      },
    },
  });

  await notifyManager(teamId, "loan_created",
    "Loan created",
    `You took out a ${loanType === "short" ? "short-term" : "long-term"} loan of ${principalAmount} CZ$. Fee: ${fee} CZ$. Total repayment: ${totalOwed} CZ$.`,
    client,
    {
      titleCode: loanType === "short" ? "notif.loanCreatedShort.title" : "notif.loanCreatedLong.title",
      titleParams: {},
      messageCode: loanType === "short" ? "notif.loanCreatedShort.message" : "notif.loanCreatedLong.message",
      messageParams: { principal: principalAmount, fee, totalOwed },
    }
  );

  return loan;
}

// ── Nødlån — oprettes automatisk hvis holdet ikke kan betale løn ───────────────

// #9543 · Nøglen, der sikrer én nødlånsudbetaling pr. hold og sæson.
function emergencyLoanCreditKey(teamId, seasonId) {
  return `emergency_loan:${teamId}:${seasonId}`;
}

/**
 * #9543 · Krediterer et gemt nødlån, hvis udbetalingen mangler, med lånets egne
 * vilkår (hovedstol, gebyr, rente), ikke dagens loan_config. Allerede udbetalt
 * = no-op; samtidige kald fanges af den unikke idempotency-nøgle.
 * @param {any} client
 * @param {{ teamId: string, seasonId: string, loan: any, auditCtx?: any }} args
 * @returns {Promise<number>} den udbetalte hovedstol, eller 0 hvis intet blev skrevet nu.
 */
async function creditStoredEmergencyLoan(client, { teamId, seasonId, loan, auditCtx = null }) {
  const key = emergencyLoanCreditKey(teamId, seasonId);
  const { data: credited, error: creditedError } = await client
    .from("finance_transactions")
    .select("id")
    .eq("idempotency_key", key)
    .maybeSingle();
  if (creditedError) throw creditedError;
  if (credited) return 0;

  const principal = Number(loan.principal) || 0;
  if (principal <= 0) return 0;
  const fee = Number(loan.origination_fee) || 0;
  const feeRate = fee / principal;
  const interestRate = Number(loan.interest_rate) || 0;
  console.warn(`  ⚠️  Emergency-lån ${loan.id} for team ${teamId} sæson ${seasonId} manglede udbetaling: krediterer nu`);
  const creditResult = await incrementBalanceWithAudit(client, {
    teamId,
    delta: principal,
    payload: {
      type: "emergency_loan",
      amount: principal,
      description: null,
      season_id: seasonId,
      actor_type: auditCtx?.actorType || FINANCE_ACTOR_TYPE.CRON,
      actor_id: auditCtx?.actorId || null,
      source_path: "loanEngine.creditStoredEmergencyLoan",
      reason_code: FINANCE_REASON.EMERGENCY_LOAN_RECEIVED,
      related_entity_type: FINANCE_RELATED_ENTITY.LOAN,
      related_entity_id: loan.id,
      idempotency_key: key,
      metadata: {
        code: "tx.emergencyLoan",
        params: { feeRate: Math.round(feeRate * 100), interestRate: Math.round(interestRate * 100) },
      },
    },
  }, { allowDuplicate: true });
  if (creditResult.skipped) return 0;

  await notifyManager(teamId, "emergency_loan",
    "⚠️ Emergency loan opened",
    `Your team couldn't cover wages. An emergency loan of ${principal} CZ$ was opened automatically with a ${(feeRate * 100).toFixed(0)}% fee and ${(interestRate * 100).toFixed(0)}% interest. Total debt: ${principal + fee} CZ$.`,
    client,
    {
      titleCode: "notif.emergencyLoan.title",
      titleParams: {},
      messageCode: "notif.emergencyLoan.message",
      messageParams: {
        amount: principal,
        feeRate: Math.round(feeRate * 100),
        interestRate: Math.round(interestRate * 100),
        totalOwed: principal + fee,
      },
    }
  );
  return principal;
}

/**
 * #9543 · Kaldes af løn- og trupkørslen FØR saldotjekket: et nødlån fra en
 * nedbrudt kørsel udbetales, også hvis saldoen siden er blevet høj nok til, at
 * der ikke skal oprettes et nyt lån. Intet lån, ingen sæson eller allerede
 * udbetalt = no-op.
 * @param {string} teamId
 * @param {string | null | undefined} seasonId
 * @param {any} [supabaseClient]
 * @param {any} [auditCtx]
 * @returns {Promise<number>} hovedstolen, hvis en manglende udbetaling blev skrevet nu, ellers 0.
 *   Lønkørslen tæller den med i sæsonens nødlånstæller, fordi den nedbrudte kørsel
 *   aldrig nåede at gøre det.
 */
export async function resumeEmergencyLoanCredit(teamId, seasonId, supabaseClient = null, auditCtx = null) {
  return (await resumeSeasonEmergencyLoan(teamId, seasonId, supabaseClient, auditCtx)).credited;
}

/**
 * #9543 · Som resumeEmergencyLoanCredit, men fortæller også, om holdet har et
 * nødlån for sæsonen. Lønkørslen tæller sæsonens nødlån ud fra det bogførte lån,
 * ikke ud fra saldoen i en genkørsel (der allerede har fået lånets penge).
 * @returns {Promise<{ loan: any, credited: number }>}
 */
export async function resumeSeasonEmergencyLoan(teamId, seasonId, supabaseClient = null, auditCtx = null) {
  if (!seasonId) return { loan: null, credited: 0 };
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  const { data: loan, error } = await client
    .from("loans")
    .select("*")
    .eq("team_id", teamId)
    .eq("loan_type", "emergency")
    .eq("season_id", seasonId)
    .maybeSingle();
  if (error) throw error;
  if (!loan) return { loan: null, credited: 0 };
  const credited = await creditStoredEmergencyLoan(client, { teamId, seasonId, loan, auditCtx });
  return { loan, credited };
}

export async function createEmergencyLoan(teamId, amountNeeded, supabaseClient = null, seasonId = null, auditCtx = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();

  // #2301 · App-guard: maks ét emergency-lån pr. (team, season). Tjekkes FØR
  // config/RPC/balance-kreditering — cron-genkørsel af season-start (fx løn
  // sprunget over pga. idempotent debitTeam, men balance stadig < løn) må
  // IKKE udstede et nyt lån oveni.
  // #9543 · Et eksisterende lån er ikke bevis for, at holdet fik pengene: gik
  // kørslen ned mellem låneindsættelsen og krediteringen, krediteres det nu med
  // lånets egne gemte vilkår (aldrig dagens loan_config) og samme idempotency-nøgle.
  // Kun håndhævet når seasonId er kendt — ældre/manuelle call-sites uden
  // seasonId falder tilbage til gammel adfærd (ingen per-sæson-nøgle at tjekke mod).
  if (seasonId) {
    const { data: existingLoan, error: existingError } = await client
      .from("loans")
      .select("*")
      .eq("team_id", teamId)
      .eq("loan_type", "emergency")
      .eq("season_id", seasonId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existingLoan) {
      console.log(`  ↩️  Emergency-lån for team ${teamId} sæson ${seasonId} findes allerede: intet nyt lån, krediteringen tjekkes`);
      const creditedNow = await creditStoredEmergencyLoan(client, { teamId, seasonId, loan: existingLoan, auditCtx });
      return { ...existingLoan, credited_principal: creditedNow };
    }
  }

  const configs = await getLoanConfig(teamId, client);
  const config = configs.find(c => c.loan_type === "emergency");

  if (!config) {
    throw new Error(
      `loan_config mangler emergency-row for team ${teamId} (division-baseret) — DB-seed-fejl, kan ikke fortsætte`
    );
  }

  const feeRate = config.origination_fee_pct;
  const interestRate = config.interest_rate_pct;

  // B2: HARD clamp — divisionsloft afledt robust fra short/long-rækken (post-B1
  // er emergency-rækken aligned, men short/long er primær SSOT for loftet).
  // Clamp-not-throw: nødlån udstedes automatisk af cron til løndækning — et kast
  // ville crashe payroll. Udsted hvad der passer, eller null (0 headroom).
  const effectiveCeiling = emergencyDebtCeiling(configs, config);

  // Prøv atomisk RPC først (serialiserer concurrent calls via pg_advisory_xact_lock).
  // RPC returnerer clamped loans-row, eller NULL hvis ingen headroom.
  // Falder tilbage til JS-clamp ved PGRST202 / "function does not exist" (legacy/test-mocks).
  let loan;
  if (typeof client.rpc === "function") {
    const { data: rpcLoan, error: rpcError } = await client.rpc("create_emergency_loan_atomic", {
      p_team_id: teamId,
      p_amount_needed: amountNeeded,
      p_origination_fee_pct: feeRate,
      p_interest_rate: interestRate,
      p_debt_ceiling: effectiveCeiling ?? null,
      p_season_id: seasonId ?? null,
    });
    if (rpcError) {
      // PGRST202 = funktion ikke eksponeret (migration ikke kørt / test-mock) → JS-fallback.
      if (rpcError.code !== "PGRST202" && !/function .* does not exist/i.test(rpcError.message || "")) {
        throw rpcError;
      }
    } else if (rpcLoan) {
      // RPC returnerer NULL når 0 headroom — afspejl det.
      loan = Array.isArray(rpcLoan) ? rpcLoan[0] : rpcLoan;
    } else {
      // RPC-sti lykkedes men returnerede null = ingen headroom.
      return null;
    }
  }

  // JS-fallback clamp (RPC ikke tilgængelig).
  let issuedPrincipal;
  if (!loan) {
    if (effectiveCeiling != null) {
      const currentDebt = await getTotalDebt(teamId, client);
      const maxResult = computeMaxLoanPrincipal({
        currentDebt,
        debtCeiling: effectiveCeiling,
        originationFeePct: feeRate,
      });
      // maxResult er null hvis intet loft — ubegrænset.
      issuedPrincipal = maxResult != null
        ? Math.min(amountNeeded, maxResult.principal)
        : amountNeeded;
    } else {
      issuedPrincipal = amountNeeded;
    }

    if (issuedPrincipal <= 0) return null;

    const { data: insertedLoan, error } = await client.from("loans").insert({
      team_id: teamId,
      loan_type: "emergency",
      principal: issuedPrincipal,
      origination_fee: computeLoanFee(issuedPrincipal, feeRate),
      interest_rate: interestRate,
      seasons_total: 1,
      seasons_remaining: 1,
      amount_remaining: issuedPrincipal + computeLoanFee(issuedPrincipal, feeRate),
      status: "active",
      season_id: seasonId ?? null,
    }).select().single();

    if (error) throw error;
    loan = insertedLoan;
  } else {
    issuedPrincipal = loan.principal;
  }

  const issuedFee = computeLoanFee(issuedPrincipal, feeRate);
  const issuedTotalOwed = issuedPrincipal + issuedFee;
  const residual = amountNeeded - issuedPrincipal; // >= 0; > 0 = løn delvist udækket

  // #2301 · idempotency_key + allowDuplicate: forsvar-i-dybden mod double-credit
  // hvis en race (to samtidige payroll-kørsler) begge passerer app-guarden ovenfor
  // FØR den ene har skrevet loans-rowet — DB-unique på finance_transactions
  // fanger den anden kreditering og ruller den tilbage (skipped=true).
  const creditResult = await incrementBalanceWithAudit(client, {
    teamId,
    delta: issuedPrincipal,
    payload: {
      type: "emergency_loan",
      amount: issuedPrincipal,
      description: null,
      season_id: seasonId,
      actor_type: auditCtx?.actorType || FINANCE_ACTOR_TYPE.CRON,
      actor_id: auditCtx?.actorId || null,
      source_path: "loanEngine.createEmergencyLoan",
      reason_code: FINANCE_REASON.EMERGENCY_LOAN_RECEIVED,
      related_entity_type: FINANCE_RELATED_ENTITY.LOAN,
      related_entity_id: loan.id,
      idempotency_key: seasonId ? emergencyLoanCreditKey(teamId, seasonId) : null,
      metadata: {
        code: "tx.emergencyLoan",
        params: {
          feeRate: Math.round(feeRate * 100),
          interestRate: Math.round(interestRate * 100),
        },
      },
    },
  }, { allowDuplicate: !!seasonId });

  if (creditResult.skipped) {
    console.warn(`  ↩️  emergency_loan-kreditering allerede skrevet for team ${teamId} sæson ${seasonId} — skip (race-defense)`);
    return { ...loan, credited_principal: 0 };
  }

  await notifyManager(teamId, "emergency_loan",
    "⚠️ Emergency loan opened",
    `Your team couldn't cover wages. An emergency loan of ${issuedPrincipal} CZ$ was opened automatically with a ${(feeRate * 100).toFixed(0)}% fee and ${(interestRate * 100).toFixed(0)}% interest. Total debt: ${issuedTotalOwed} CZ$.`,
    client,
    {
      titleCode: "notif.emergencyLoan.title",
      titleParams: {},
      messageCode: "notif.emergencyLoan.message",
      messageParams: {
        amount: issuedPrincipal,
        feeRate: Math.round(feeRate * 100),
        interestRate: Math.round(interestRate * 100),
        totalOwed: issuedTotalOwed,
      },
    }
  );

  // residual > 0 = lønnen er delvist udækket (hård clamp nåede loftet).
  // B3-escalation opdager dette via getTotalDebt — men manageren adviseres nu.
  if (residual > 0) {
    await notifyManager(teamId, "emergency_loan_breach",
      "🚨 Wages partially uncovered — debt cap reached",
      `Your emergency loan was capped at ${issuedPrincipal} CZ$ (division ceiling ${effectiveCeiling} CZ$ reached). ${residual} CZ$ of wages could not be covered. Sell riders or reduce costs immediately.`,
      client,
      {
        titleCode: "notif.emergencyLoanBreach.title",
        titleParams: {},
        messageCode: "notif.emergencyLoanBreach.message",
        messageParams: { breachAmount: residual, ceiling: effectiveCeiling },
      }
    );
  }

  // #9543 · credited_principal = hvad holdet faktisk fik udbetalt i DETTE kald
  // (0 ved en idempotent genkørsel). Lønrapporten bruger det i stedet for underskuddet.
  return { ...loan, credited_principal: issuedPrincipal };
}

// ── Betal rate på et lån ──────────────────────────────────────────────────────

export async function repayLoan(loanId, teamId, amount, supabaseClient = null, auditCtx = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();

  // #2302: pre-flight lookup for friendly "not found"/"already paid off"
  // errors + the bid-commitment check below. NOT the source of truth for the
  // actual mutation — repay_loan_atomic re-validates loan ownership/status/
  // balance itself, under an advisory lock + FOR UPDATE, so a concurrent
  // repay or a stale read here can never create money or double-spend debt.
  // #2997: PGRST116 ("ingen række") ER den legitime not-found-sti lige nedenfor.
  // Enhver ANDEN fejl er en reel læsefejl, og uden `error` bundet blev den
  // maskeret som "Lån ikke fundet"/"Ikke nok midler" — en løgn til manageren og
  // usynlig i Sentry.
  const { data: loan, error: loanError } = await client.from("loans").select("*").eq("id", loanId).single();
  if (loanError && loanError.code !== "PGRST116") {
    throw new Error(`Could not load loan ${loanId}: ${loanError.message}`);
  }
  if (!loan || loan.team_id !== teamId) throw new Error("Lån ikke fundet");
  if (loan.status === "paid_off") throw new Error("Lånet er allerede betalt");

  const { data: team, error: teamError } = await client.from("teams").select("balance").eq("id", teamId).single();
  if (teamError && teamError.code !== "PGRST116") {
    throw new Error(`Could not load balance for team ${teamId}: ${teamError.message}`);
  }
  if (!team || team.balance < amount) throw new Error("Ikke nok midler");

  // #44: penge låst i aktive bud/autobud kan ikke bruges til at betale gæld.
  // Eksempel fra issue: balance 500K, gæld 200K, 400K i bud → kun 100K kan betales.
  // Worst-case commitment = MAX(current_price, proxy_max) for leading + proxy_max
  // for ikke-leading auktioner. Klamper repay til (balance - commitment).
  const commitment = await fetchTeamCommitment(client, teamId);
  const availableForRepay = Math.max(0, team.balance - commitment);
  if (amount > availableForRepay) {
    // #666: throw'en boble til api.js der mapper code → http response. Frontend
    // viser via t() i errors-namespace. Behold EN fallback i Error.message så
    // logs + ikke-coded clients ser noget meningsfuldt.
    const err = new Error(
      `You only have ${availableForRepay} CZ$ available — the rest is locked in active bids or autobids`,
    );
    err.code = "error.repayInsufficient";
    err.params = { available: availableForRepay };
    throw err;
  }

  // #2302: hele mutationen (lås → validér balance+amount_remaining → debitér
  // teams.balance + skriv finance_transactions-ledger + opdatér loans) sker nu
  // i ÉN Postgres-transaktion (repay_loan_atomic, database/2026-07-10-repay-
  // loan-atomic.sql). Fjerner det gamle "opdatér loan FØRST, debitér balance
  // BAGEFTER i separat kald"-hul (fejl mellem de to trin slettede gæld uden
  // betaling) + tilføjer row-level lås mod concurrent repayments.
  const repaySeasonId = await fetchActiveSeasonId(client);
  const { data: rpcData, error: rpcError } = await client.rpc("repay_loan_atomic", {
    p_loan_id: loanId,
    p_team_id: teamId,
    p_amount: amount,
    p_finance_payload: {
      season_id: repaySeasonId,
      actor_type: auditCtx?.actorType || FINANCE_ACTOR_TYPE.API,
      actor_id: auditCtx?.actorId || null,
      source_path: "loanEngine.repayLoan",
      reason_code: FINANCE_REASON.LOAN_REPAYMENT,
      related_entity_type: FINANCE_RELATED_ENTITY.LOAN,
      related_entity_id: loanId,
    },
  });

  if (rpcError) {
    // repay_loan_atomic RAISE'r med præcis de samme beskeder som de gamle
    // JS-checks kastede (se pre-flight ovenfor) — forward message'n uændret
    // så API-fejl-kontrakten (message-only, ingen .code) er bevaret uden at
    // duplikere strengene her (i18n-leak-ratchet, #1068).
    throw new Error(rpcError.message || "Loan repayment failed");
  }

  const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  const actualAmount = result.paid;
  const newRemaining = result.remaining;
  const isPaidOff = result.paid_off;

  if (isPaidOff) {
    await notifyManager(teamId, "loan_paid_off",
      "✅ Loan repaid",
      "Congratulations! You've fully repaid your loan.",
      client,
      {
        titleCode: "notif.loanPaidOff.title",
        titleParams: {},
        messageCode: "notif.loanPaidOff.message",
        messageParams: {},
      }
    );
  }

  // #2326: interest-first split fra RPC'en (interest_paid/principal_paid).
  // Nullish-fallback: en endnu ikke opdateret RPC (pre-#2326-migration)
  // returnerer ikke nøglerne — behold da undefined i stedet for at gætte.
  return {
    paid: actualAmount,
    remaining: isPaidOff ? 0 : newRemaining,
    paid_off: isPaidOff,
    interest_paid: result.interest_paid,
    principal_paid: result.principal_paid,
  };
}

// ── Tvunget afdrag fra tvangssalg (forced debt sale, #2303) ───────────────────
//
// Finance-audit 10/7 fund: tvangssalg ved gældsbrud (economyEngine.processTeam-
// SeasonPayroll, debt-breach-streak-blokken) krediterede salgsprovenuet til
// balancen, men rørte aldrig loans.amount_remaining — loopet stoppede på et
// fiktivt runningDebt-estimat, så den reelle gæld var uændret næste sæson og
// bruddet gentog sig. Fix: afdrag lånene DIREKTE med provenuet, ældste lån
// først, via repay_loan_atomic (samme atomiske RPC som repayLoan()).
//
// Kalder RPC'en DIREKTE i stedet for at genbruge repayLoan(): repayLoan's
// bid-commitment-preflight (fetchTeamCommitment) beskytter en MANAGER mod at
// betale gæld med penge der er låst i aktive bud — irrelevant her, da
// provenuet lige er krediteret FRA selve salget (season-start-cron-kontekst,
// ingen spiller-handling), og en preflight-fejl her ville forhindre selve
// gældsafdraget bruddet skal løse. Af samme grund kræver RPC'en ikke dækning for
// FORCED_DEBT_REPAYMENT (#9566): er kassen i minus efter lønnen, går pengene stadig til
// lånet. Springer også repayLoan's loan_paid_off
// "Congratulations!"-notifikation over — uegnet tone under et tvangssalg.
//
// metadata_code_final/metadata_code_remaining lader RPC'en (se
// database/2026-07-10-repay-loan-atomic-forced-sale-metadata.sql) skrive
// tx.forcedDebtRepaymentFinal/Remaining i stedet for de almindelige
// tx.loanRepaymentFinal/Remaining-koder, så spillerens historik kan skelne
// et tvangsafdrag fra en frivillig repayLoan()-betaling.
export async function repayLoansFromForcedSale(teamId, creditAmount, supabaseClient = null, seasonId = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  if (!creditAmount || creditAmount <= 0) return { totalRepaid: 0, loans: [] };

  const { data: loans, error } = await client
    .from("loans")
    .select("id, amount_remaining")
    .eq("team_id", teamId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error) throw error;

  let remainingCredit = creditAmount;
  const repaid = [];

  for (const loan of loans || []) {
    if (remainingCredit <= 0) break;
    if (!loan.amount_remaining || loan.amount_remaining <= 0) continue;
    const amount = Math.min(remainingCredit, loan.amount_remaining);

    const { data: rpcData, error: rpcError } = await client.rpc("repay_loan_atomic", {
      p_loan_id: loan.id,
      p_team_id: teamId,
      p_amount: amount,
      p_finance_payload: {
        season_id: seasonId,
        actor_type: FINANCE_ACTOR_TYPE.CRON,
        actor_id: null,
        source_path: "loanEngine.repayLoansFromForcedSale",
        reason_code: FINANCE_REASON.FORCED_DEBT_REPAYMENT,
        related_entity_type: FINANCE_RELATED_ENTITY.LOAN,
        related_entity_id: loan.id,
        metadata_code_final: "tx.forcedDebtRepaymentFinal",
        metadata_code_remaining: "tx.forcedDebtRepaymentRemaining",
      },
    });
    if (rpcError) throw new Error(rpcError.message || "Forced debt repayment failed");

    const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    remainingCredit -= result.paid;
    repaid.push({
      loan_id: loan.id,
      paid: result.paid,
      remaining: result.remaining,
      paid_off: result.paid_off,
      // #2326: interest-first split (undefined hvis RPC'en er pre-#2326).
      interest_paid: result.interest_paid,
      principal_paid: result.principal_paid,
    });
  }

  return { totalRepaid: creditAmount - remainingCredit, loans: repaid };
}

// ── Tilskriv renter ved sæsonafslutning ───────────────────────────────────────

// #2304 (finance-audit 10/7): renten kapitaliseres IKKE længere som en
// kontant-lignende finance_transactions-post — den blev dobbelttalt (én gang
// her, én gang inde i den efterfølgende loan_repayment-debitering) og
// hero-cashflow-nettet i sæsonrapporten matchede ikke den faktiske
// balanceændring (der sker jo ingen debitering af teams.balance ved
// kapitalisering). Renten akkumuleres nu synligt på selve lånet
// (loans.accrued_interest, database/2026-07-10-loans-accrued-interest.sql) —
// UI viser tallet direkte i stedet for at læne sig på en ledger-linje.
//
// #535: Returnerer { charged: [{ loan_id, interest, skipped }], seasonInterest } så
// payroll-summary kan aggregere counts + totaler. Charged-array er backward
// compatible — callers der ignorerer return-værdien påvirkes ikke.
export async function processLoanInterest(teamId, seasonId, supabaseClient = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  // A forced repayment can have closed a loan between two attempts. Its
  // original charge still belongs to this season's assessment.
  /** @type {any[]} */
  const loans = await readAll(() => {
    const query = client.from("loans").select("*").eq("team_id", teamId);
    return seasonId
      ? query.or(`status.eq.active,last_interest_season_id.eq.${seasonId}`)
      : query.eq("status", "active");
  });

  const charged = [];

  for (const loan of loans) {
    // #9543 · Et lån fra den sæson, der køres (sæsonens nødlån), har ingen rente
    // til gode endnu. Første kørsel oprettede det efter rentetrinnet; en genkørsel
    // må ikke tilskrive rente på det.
    if (seasonId && loan.season_id === seasonId) continue;
    if (seasonId && loan.last_interest_season_id === seasonId) {
      charged.push({ loan_id: loan.id, interest: bookedInterest(loan, seasonId), skipped: true });
      continue;
    }
    const interest = Math.round(loan.amount_remaining * loan.interest_rate);
    const newRemaining = loan.amount_remaining + interest;
    const newAccruedInterest = (loan.accrued_interest || 0) + interest;
    const newSeasonsRemaining = loan.seasons_remaining - 1;

    // Idempotency: betinget UPDATE (erstatter det gamle unique-index-på-
    // finance_transactions-mønster, som forudsatte en INSERT). Kun rows hvor
    // last_interest_season_id enten er NULL eller afviger fra denne sæson
    // opdateres — en 2. cron-kørsel for samme sæson rammer 0 rows og skipper
    // stille i stedet for at dobbelt-charge.
    const charge = (/** @type {Record<string, unknown>} */ extra) => client
      .from("loans")
      .update({
        amount_remaining: newRemaining,
        accrued_interest: newAccruedInterest,
        last_interest_season_id: seasonId,
        seasons_remaining: newSeasonsRemaining,
        updated_at: new Date().toISOString(),
        ...extra,
      })
      .eq("id", loan.id)
      .or(`last_interest_season_id.is.null,last_interest_season_id.neq.${seasonId}`)
      .select("id");
    let { data: updatedRows, error: updateError } = await charge({ last_interest_amount: interest });
    // #9566 · Kolonnen lægges på efter merge: indtil da lægges renten på som før.
    if (isMissingColumnError(updateError, "last_interest_amount")) {
      ({ data: updatedRows, error: updateError } = await charge({}));
    }
    if (updateError) throw updateError;

    if (!updatedRows || updatedRows.length === 0) {
      // En anden kørsel kan have vundet den betingede skrivning efter vores læsning.
      const { data: winner, error } = await client.from("loans")
        .select("*")
        .eq("id", loan.id).eq("team_id", teamId).single();
      if (error) throw error;
      charged.push({ loan_id: loan.id, interest: bookedInterest(winner, seasonId), skipped: true });
      continue;
    }

    charged.push({ loan_id: loan.id, interest, skipped: false });
  }

  // #9566 · Sæsonens rente er den samme, uanset hvor mange gange sæsonstarten køres:
  // `charged` har også de lån, der fik renten i et tidligere forsøg eller er betalt ud siden.
  const seasonInterest = charged.reduce((sum, { interest }) => sum + interest, 0);
  return { charged, seasonInterest };
}

// #9566 · Den rente, lånet fik lagt på i sæsonen. Er beløbet ukendt (lagt på, før kolonnen
// fandtes), regnes det som 0 og logges: det kan ikke udledes af den samlede rente.
function bookedInterest(loan, seasonId) {
  if (loan.last_interest_season_id !== seasonId) {
    throw new Error("Cannot verify the season of the loan interest charge");
  }
  const amount = Number(loan.last_interest_amount);
  if (loan.last_interest_amount == null && Number(loan.interest_rate) !== 0) {
    console.warn(`[economy] loan ${loan.id}: interest for season ${seasonId} is unknown, counted as 0`);
  }
  return Number.isSafeInteger(amount) ? amount : 0;
}

// ── Intern helper ─────────────────────────────────────────────────────────────

/** @param {any} [supabaseClient] @param {any} [metadata] */
async function notifyManager(teamId, type, title, message, supabaseClient = null, metadata = null) {
  const client = supabaseClient ?? await getDefaultSupabaseClient();
  await notifyTeamOwnerShared({
    supabase: client,
    teamId,
    type,
    title,
    message,
    metadata,
  });
}
