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
 * Kontrol af cd4dfc74, d6428685, 5179e7ba, cf788de4 og 2577c811: svarene gemmes pr. noegle
 * (konto + saldo), og hvert svar har loebenummeret for det opslag, der hentede det. Hver
 * linje (montering) har sit eget minimumsloebenummer og viser kun svar hentet efter det. Saa
 * venter en linje, der skifter, paa et friskt svar, mens en linje, der allerede kender
 * beloebet, beholder det ved en fejl (#6181). Linjen udregner sit minimum i render uden at
 * skrive til lageret; saldoskift paa tvaers af linjer udledes af den faelles, bekraeftede
 * holdsaldo, som kun skrives fra en effekt.
 */
export interface LockedSalesStore {
  lookups: number;
  latestFor: Map<string, number>;
  /** Det seneste gyldige svar pr. noegle. En fejl overskriver det aldrig (#6181). */
  answers: Map<string, LockedSalesSnapshot>;
  /**
   * Kontrol af 2577c811, punkt 1: den faelles, bekraeftede saldo (konto + holdets saldo fra
   * den delte holdlaesning) og loebenummeret, da den sidst skiftede (0 = ingen skift endnu).
   * Skrives kun fra en effekt, aldrig fra render, saa en skjult eller forkastet visning med
   * en anden saldo ikke flytter noget.
   */
  confirmed: { key: string; since: number } | null;
}

export function createLockedSalesStore(): LockedSalesStore {
  return { lookups: 0, latestFor: new Map(), answers: new Map(), confirmed: null };
}

/**
 * Kontrol af 1b846040: den bekraeftede saldo, som den gaelder i denne render. Effekten skriver
 * den foerst bagefter; indtil da udledes den rent af den aktuelle bekraeftede noegle (eller den
 * gemte, hvis den aktuelle er ukendt), med samme loebenummer, som effekten vil give et skift.
 */
export function confirmedLockedSalesNow(
  store: LockedSalesStore,
  confirmedKey: string | null,
): { key: string; since: number } | null {
  const stored = store.confirmed;
  if (confirmedKey === null) return stored;
  if (stored === null) return { key: confirmedKey, since: 0 };
  if (stored.key === confirmedKey) return stored;
  return { key: confirmedKey, since: store.lookups + 1 };
}

/** Den faelles saldo er bekraeftet som key (kaldes fra en effekt). Et skift giver et nyt loebenummer. */
export function noteConfirmedLockedSalesKey(store: LockedSalesStore, key: string): void {
  if (store.confirmed === null) { store.confirmed = { key, since: 0 }; return; }
  if (store.confirmed.key === key) return;
  store.lookups += 1;
  store.confirmed = { key, since: store.lookups };
}

/**
 * Hvad en linje (een montering) sidst saa: sin seneste kendte noegle, om saldoen siden var
 * ukendt, og det mindste loebenummer, et svar skal have, for at linjen viser det.
 */
export interface LockedSalesLine {
  lastKey: string | null;
  viaUnknown: boolean;
  minSeq: number;
}

export const NEW_LOCKED_SALES_LINE: LockedSalesLine = Object.freeze({ lastKey: null, viaUnknown: false, minSeq: 0 }) as LockedSalesLine;

/**
 * Kaldes i render med linjens noegle nu (null = saldo eller konto ukendt). Ren: laeser
 * lageret, skriver aldrig. Linjens nye minimum:
 *  - skifter linjen noegle, ogsaa A -> ukendt saldo -> A (kontrol af 5179e7ba, punkt 1):
 *    kun svar fra opslag startet efter nu;
 *  - en ny montering paa den bekraeftede saldo: svar hentet efter saldoens seneste skift,
 *    saa det kendte beloeb staar straks og bliver staaende ved en fejl (kontrol af 2577c811);
 *  - en ny montering paa en anden saldo end den bekraeftede (punkt 2): kun friske svar.
 * confirmedKey er den bekraeftede saldo i denne render (kontrol af 1b846040): er den allerede
 * skiftet til B, foer effekten har skrevet det, viser en ny A-linje aldrig A's gamle beloeb.
 * Andre linjer paa samme noegle beholder deres kendte beloeb (kontrol af cf788de4).
 * Returnerer linjens nye tilstand; samme objekt, hvis intet er sket.
 */
export function trackLockedSalesLine(
  store: LockedSalesStore,
  line: LockedSalesLine,
  key: string | null,
  confirmedKey: string | null = null,
): LockedSalesLine {
  if (key === null) {
    if (line.lastKey === null || line.viaUnknown) return line;
    return { ...line, viaUnknown: true };
  }
  if (line.lastKey === null) {
    const confirmed = confirmedLockedSalesNow(store, confirmedKey);
    const minSeq = confirmed === null ? 0 : confirmed.key === key ? confirmed.since : store.lookups + 1;
    return { lastKey: key, viaUnknown: false, minSeq };
  }
  if (line.lastKey !== key || line.viaUnknown) {
    return { lastKey: key, viaUnknown: false, minSeq: store.lookups + 1 };
  }
  return line;
}

/** Et nyt opslag for key; dets loebenummer. */
export function startLockedSalesLookup(store: LockedSalesStore, key: string): number {
  store.lookups += 1;
  store.latestFor.set(key, store.lookups);
  return store.lookups;
}

/**
 * Svaret fra opslag seq. Kun det seneste opslag for noeglen gemmes. fetchedSeq er
 * loebenummeret for det kald, svaret kom fra (et delt kald kan vaere startet foer).
 * Et gyldigt svar, ogsaa et tomt, er kendt. #6181: en fejl (null) overskriver aldrig det
 * sidst kendte svar; hver linje afgoer selv, om det er nyt nok (minSeq).
 * Returnerer det gemte svar, eller null hvis intet er gemt.
 */
export function finishLockedSalesLookup(
  store: LockedSalesStore, userId: string, key: string, seq: number, fetched: LockedSales | null, fetchedSeq: number = seq,
): LockedSalesSnapshot | null {
  if (store.latestFor.get(key) !== seq || fetched === null) return null;
  const previous = store.answers.get(key) ?? null;
  if (previous !== null && previous.userId === userId && previous.seq > fetchedSeq) return null;
  const next = { userId, key, seq: fetchedSeq, data: fetched };
  store.answers.set(key, next);
  return next;
}

/**
 * Det kendte svar for den konto og saldo, linjen viser nu, eller null. Uden hold (ingen
 * saldo) eller uden konto er intet kendt; et svar hentet foer linjens minimum (fra foer et
 * skift) er heller ikke kendt.
 */
export function knownLockedSales(
  store: LockedSalesStore, viewerId: string | null, refreshKey: unknown, minSeq = 0,
): LockedSalesSnapshot | null {
  if (refreshKey == null || viewerId === null) return null;
  const snapshot = store.answers.get(lockedSalesShareKey(viewerId, refreshKey)) ?? null;
  if (snapshot === null || snapshot.data === null || snapshot.userId !== viewerId) return null;
  return snapshot.seq >= minSeq ? snapshot : null;
}

export function lockedSalesKnown(store: LockedSalesStore, viewerId: string | null, refreshKey: unknown, minSeq = 0): boolean {
  return knownLockedSales(store, viewerId, refreshKey, minSeq) !== null;
}

/**
 * Det, en linje maa vise: kun et kendt svar. Saa ser en ny konto aldrig forrige kontos
 * beloeb (kontrol af 9864365f, P1), og et gammelt beloeb staar aldrig efter et skift.
 */
export function visibleLockedSales(store: LockedSalesStore, viewerId: string | null, refreshKey: unknown, minSeq = 0): LockedSales {
  return knownLockedSales(store, viewerId, refreshKey, minSeq)?.data ?? NO_LOCKED_SALES;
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
