// #6181 · Den rene del af saelgers laaste salg (testes direkte med node --test).

export interface LockedSale {
  id: string;
  dealType: string;
  riders: Array<{ id: string; name: string }>;
  race: { id: string; name: string } | null;
  endsAt: string | null;
  daysLeft: number | null;
  amount: number;
}

export interface LockedSales {
  total: number;
  sales: LockedSale[];
}

export const NO_LOCKED_SALES: LockedSales = Object.freeze({ total: 0, sales: [] }) as LockedSales;

/** Svaret fra GET /api/me/locked-sales, renset: alt uventet bliver "intet laast". */
export function lockedSalesFromResponse(data: unknown): LockedSales {
  if (!data || typeof data !== "object") return NO_LOCKED_SALES;
  const raw = (data as { sales?: unknown }).sales;
  const sales = Array.isArray(raw)
    ? (raw as LockedSale[]).filter((s) => s && typeof s.id === "string" && Number(s.amount) > 0)
    : [];
  if (sales.length === 0) return NO_LOCKED_SALES;
  return { total: sales.reduce((sum, s) => sum + Number(s.amount), 0), sales };
}

/**
 * Noeglen, som samtidige kald deler svar paa: brugeren + saldoen. Brugeren skal med,
 * saa et brugerskift med samme saldo aldrig ser forrige holds laaste salg (Codex P1).
 */
export function lockedSalesShareKey(userId: string, refreshKey: unknown): string {
  return `${userId}:${String(refreshKey)}`;
}

/**
 * Maa et kald genbruge det delte svar? Kun samme noegle inden for vinduet. En besked
 * om et nyt laast salg eller en refusion (fresh) henter altid paa ny, ogsaa selv om
 * saldoen er den samme (lokal Codex P2).
 */
export function canReuseShared(
  shared: { key: string; at: number } | null, key: string, nowMs: number, windowMs: number, fresh: boolean,
): boolean {
  return !fresh && shared !== null && shared.key === key && nowMs - shared.at < windowMs;
}

/**
 * Samler mange anmodninger i traek (dommerens B1): hoejst eet kald ad gangen plus eet
 * efterfoelgende. Kommer der anmodninger, mens et kald koerer, starter praecis eet nyt
 * kald, naar det er faerdigt, med den seneste anmodnings argument. Saa henter en ny
 * besked altid paa ny (kaldet starter efter beskeden), men en byge af beskeder og
 * flere steder paa skaermen giver tilsammen hoejst to kald. Kaster aldrig.
 */
export function coalesceLatest<A>(run: (arg: A) => Promise<void>): (arg: A) => Promise<void> {
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  let queuedArg: A;
  const start = (arg: A): Promise<void> => {
    const p: Promise<void> = Promise.resolve()
      .then(() => run(arg))
      .catch(() => { /* non-critical: kalderen haandterer selv fejl; koeen maa aldrig sidde fast */ })
      .then(() => { if (inFlight === p) inFlight = null; });
    inFlight = p;
    return p;
  };
  return (arg: A) => {
    if (!inFlight) return start(arg);
    queuedArg = arg;
    if (!queued) {
      queued = inFlight.then(() => {
        queued = null;
        return start(queuedArg);
      });
    }
    return queued;
  };
}

export interface LockedSalesSnapshot {
  userId: string;
  /** lockedSalesShareKey(userId, saldoen), som svaret er hentet med. */
  key: string;
  /** Opslagets loebenummer (kontrol af cd4dfc74, punkt 2). */
  seq: number;
  /** null = ukendt: svaret kom ikke (fejl, 429, netvaerk). */
  data: LockedSales | null;
}

/**
 * Den noegle, der slaas op nu, og loebenummeret for det opslag, hvor den blev aktuel.
 * Kontrol af cd4dfc74, punkt 2 (A->B->A): et svar hentet for A, foer saldoen var B, er
 * ikke laengere kendt, naar saldoen bliver A igen; kun svar fra efter skiftet tilbage er.
 */
export interface LockedSalesRun { key: string; since: number }

/** Et nyt opslag med loebenummer seq for noeglen key. Samme noegle: samme forloeb. */
export function noteLockedSalesLookup(run: LockedSalesRun | null, key: string, seq: number): LockedSalesRun {
  return run !== null && run.key === key ? run : { key, since: seq };
}

/** Et svar maa kun bruges, naar dets noegle er den aktuelle, og det er det seneste opslag. */
export function acceptLockedSalesAnswer(run: LockedSalesRun | null, latestSeq: number, key: string, seq: number): boolean {
  return run !== null && run.key === key && seq === latestSeq;
}

function sameRun(snapshot: LockedSalesSnapshot, run: LockedSalesRun | null): boolean {
  return run !== null && snapshot.key === run.key && snapshot.seq >= run.since;
}

/**
 * Det, skaermen ved efter et kald: svaret for netop denne konto og saldo. Et gyldigt
 * svar, ogsaa et tomt, er kendt. #6181: en fejl (429, 500, netvaerk) beholder det sidst
 * kendte beloeb, naar noeglen (konto + saldo) er den samme og ikke har skiftet imellem.
 * Kontrol af dbb0aa3d og cd4dfc74: skifter noeglen (konto- eller saldoskift, ogsaa A->B->A),
 * er beloebet ukendt, ikke det gamle.
 */
export function nextLockedSales(
  previous: LockedSalesSnapshot | null, run: LockedSalesRun | null,
  userId: string, key: string, seq: number, fetched: LockedSales | null,
): LockedSalesSnapshot {
  if (fetched === null && previous !== null && previous.userId === userId && previous.key === key && sameRun(previous, run)) {
    return previous;
  }
  return { userId, key, seq, data: fetched };
}

/**
 * Er svaret kendt for den konto og den saldo, der vises nu? Efter et saldoskift (ogsaa
 * tilbage til en tidligere saldo) er det ukendt, til et nyt svar er hentet. Uden hold
 * (ingen saldo) eller uden konto er det aldrig kendt.
 */
export function lockedSalesKnown(
  snapshot: LockedSalesSnapshot | null, viewerId: string | null, refreshKey: unknown, run: LockedSalesRun | null,
): boolean {
  return refreshKey != null && viewerId !== null && snapshot !== null && snapshot.data !== null
    && snapshot.userId === viewerId && snapshot.key === lockedSalesShareKey(viewerId, refreshKey)
    && sameRun(snapshot, run);
}

/**
 * Det, en linje maa vise: kun et kendt svar (se lockedSalesKnown). Saa ser en ny konto
 * aldrig forrige kontos beloeb (kontrol af 9864365f, P1), og et gammelt beloeb staar
 * aldrig efter et saldoskift (kontrol af dbb0aa3d og cd4dfc74).
 */
export function visibleLockedSales(
  snapshot: LockedSalesSnapshot | null, viewerId: string | null, refreshKey: unknown, run: LockedSalesRun | null,
): LockedSales {
  return lockedSalesKnown(snapshot, viewerId, refreshKey, run) && snapshot?.data ? snapshot.data : NO_LOCKED_SALES;
}

/** Skal cachen toemmes? Ja ved logud og ved skift til en anden konto. */
export function shouldResetLockedSales(snapshot: LockedSalesSnapshot | null, nextViewerId: string | null): boolean {
  return snapshot !== null && snapshot.userId !== nextViewerId;
}

/**
 * Noeglen til "slutter om N dage" / "slutter i dag"; null = ingen tid at vise.
 * Dommerens punkt 8 (#6181): et negativt tal betyder, at sidste etape laa foer i dag
 * (loebet er koert, men ikke gjort faerdigt). Saa vises kun loebets navn, aldrig
 * "slutter i dag". Backenden sender null i det tilfaelde; dette er andet vaern.
 */
export function endsInKey(daysLeft: number | null): { key: string; count?: number } | null {
  if (daysLeft == null || !Number.isFinite(daysLeft) || daysLeft < 0) return null;
  return daysLeft === 0 ? { key: "lockedSalesBox.endsToday" } : { key: "lockedSalesBox.endsIn", count: daysLeft };
}
