// #6181 · Saelgers laaste salgspenge (ejerens udgave A, 13/11).
//
// Saldoen er det, holdet kan bruge. Under den staar "+X CZ$ laast" (menuen,
// dashboardets saldokort og Oekonomis saldokort), og Oekonomi viser boksen
// "Laast til holdskifte" med een linje pr. laast salg: rytter, loeb, hvor laenge
// loebet har tilbage, beloeb og "Udbetales, naar rytteren skifter hold".
//
// Data kommer fra GET /api/me/locked-sales (eget hold, sale_escrows med status
// 'held'). Ingen laaste salg = intet renderes, saa siden er uaendret, saa laenge
// kontakten sale_escrow_enabled er slukket og intet er laast.
//
// TASTE: hairline-Card, ingen guld, tabulaere tal, rytter- og loebsnavne er links (P12).
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import Card from "../ui/Card.jsx";
import RiderLink from "../RiderLink.jsx";
import RaceLink from "../RaceLink.jsx";
import { authHeaders, supabase } from "../../lib/supabase";
import { apiFetch } from "../../lib/apiFetch.ts";
import { coalesceUntilVisible } from "../../lib/whenTabVisible.ts";
import { useDataScope } from "../../data/useDataScope.ts";
import { formatNumber } from "../../lib/intl.js";
import {
  canReuseShared, coalesceLatest, createLockedSalesStore, endsInKey, finishLockedSalesLookup, NEW_LOCKED_SALES_LINE,
  noteConfirmedLockedSalesKey,
  lockedSalesFromResponse, lockedSalesKnown, lockedSalesShareKey, shouldResetLockedSales,
  startLockedSalesLookup, trackLockedSalesLine, visibleLockedSales, type LockedSales, type LockedSalesLine,
  type LockedSalesSnapshot,
} from "./lockedSalesModel.ts";

const API = import.meta.env.VITE_API_URL;

// Menuen, dashboardet og Oekonomi viser altid samme svar: hvert svar gaar til alle
// steder paa skaermen. Kald, der starter inden for et kort vindue, deles (aldrig en
// gammel liste). Noeglen er brugeren + saldoen, saa et brugerskift aldrig ser et
// andet holds salg.
const SHARE_WINDOW_MS = 5000;
/** Sendes, naar et salg kan vaere laast eller afregnet uden at saldoen aendrer sig (fx en ny besked). */
export const LOCKED_SALES_REFRESH_EVENT = "cz:locked-sales-refresh";
let shared: { key: string; at: number; seq: number; promise: Promise<LockedSales | null> } | null = null;
/** Det senest gemte svar; bruges kun til at se, om kontoen er skiftet. */
let latest: LockedSalesSnapshot | null = null;
const listeners = new Set<() => void>();
// Kontrol af cd4dfc74 og d6428685: svarene pr. noegle (konto + saldo) og deres loebenumre.
let store = createLockedSalesStore();
// Kontrol af 9864365f, P1: cachen er bundet til kontoen. Den, der er logget ind nu,
// foelges her; ved logud eller kontoskift toemmes cachen, og et svar undervejs til den
// forrige konto kasseres (loebenummeret), saa en ny konto aldrig ser forrige kontos beloeb.
let viewerId: string | null = null;
let authWatched = false;

function setViewer(nextViewerId: string | null): void {
  viewerId = nextViewerId;
  if (!shouldResetLockedSales(latest, nextViewerId)) return;
  latest = null;
  shared = null;
  // Loebenumrene fortsaetter, saa et svar undervejs til den forrige konto aldrig passer ind.
  store = { ...createLockedSalesStore(), lookups: store.lookups + 1 };
  for (const listener of listeners) listener();
}

function watchAuth(): void {
  if (authWatched) return;
  authWatched = true;
  supabase.auth.onAuthStateChange((_event, session) => { setViewer(session?.user?.id ?? null); });
}

/** null = intet gyldigt svar (fejl, 429, netvaerk); samme noegle beholder det sidst kendte (#6181). */
async function fetchLockedSales(headers: Record<string, string>): Promise<LockedSales | null> {
  try {
    const res = await apiFetch(`${API}/api/me/locked-sales`, { headers });
    return res.ok ? lockedSalesFromResponse(res.data) : null;
  } catch {
    // non-critical: uden svar staar det sidst kendte for samme konto og saldo (#6181).
    return null;
  }
}

// Kun det nyeste opslag for en noegle maa gemme sit svar: et forsinket svar fra et aeldre
// opslag (fx en bruger, der lige er logget ud) maa aldrig overskrive det nyere (lokal
// Codex P1). Svar gemmes pr. noegle, saa et sent svar for B aldrig fjerner svaret for A.
// minSeq: den kaldende linjes minimum; et delt kald, startet foer linjens skift, genbruges ikke.
async function loadLockedSales(
  refreshKey: unknown, { fresh = false, minSeq = 0 }: { fresh?: boolean; minSeq?: number } = {},
): Promise<void> {
  const [{ data }, headers] = await Promise.all([supabase.auth.getSession(), authHeaders({ json: false })]);
  const userId = data.session?.user?.id;
  if (!userId || !headers) return;
  const key = lockedSalesShareKey(userId, refreshKey);
  const target = store;
  const seq = startLockedSalesLookup(target, key);
  const now = Date.now();
  const entry = shared && canReuseShared(shared, key, now, SHARE_WINDOW_MS, fresh) && shared.seq >= minSeq
    ? shared
    : { key, at: now, seq, promise: fetchLockedSales(headers) };
  shared = entry;
  const fetched = await entry.promise;
  const { data: current } = await supabase.auth.getSession();
  if (target !== store || current.session?.user?.id !== userId) return;
  viewerId = userId;
  const stored = finishLockedSalesLookup(target, userId, key, seq, fetched, entry.seq);
  if (stored === null) return;
  latest = stored;
  for (const listener of listeners) listener();
}

// En ny besked henter altid paa ny, men samlet for hele skaermen: en byge af beskeder
// og flere steder paa skaermen giver hoejst eet kald ad gangen plus eet efterfoelgende
// (dommerens B1; ruten deler loft med mange andre laeseveje).
const refreshFreshShared = coalesceLatest((refreshKey: unknown) => loadLockedSales(refreshKey, { fresh: true }));

/**
 * @param refreshKey  saldoen; en ny saldo (fx efter en udbetaling) henter igen. Et nyt
 *   laast salg eller en refusion aendrer ikke saelgerens saldo, saa listen hentes ogsaa
 *   ved hvert sideskift, naar fanen faar fokus, og naar en ny besked ankommer.
 */
export function useLockedSalesStatus(refreshKey: unknown): { data: LockedSales; known: boolean } {
  // #9447: en linje, der monteres efter sidemenuens, starter med det kendte svar i stedet
  // for "intet laast" og vokser derfor ikke bagefter (siden hopper ikke). Kontrol af
  // 9864365f, P1: kun naar holdet er kendt og svaret er hentet for den konto, der er
  // logget ind nu (visibleLockedSales).
  const [, setVersion] = useState(0);
  // Kontrol af d6428685, 5179e7ba og cf788de4: skifter linjens noegle (ogsaa A -> ukendt
  // saldo -> A), eller monteres den paa en anden noegle end den, en linje senest skiftede
  // til, faar linjen synkront, i denne render og foer noget asynkront kald, et nyt
  // minimumsloebenummer. Den viser saa kun svar hentet efter skiftet; andre linjer paa samme
  // noegle beholder deres kendte beloeb, ogsaa hvis et nyt opslag fejler (#6181).
  const [line, setLine] = useState<LockedSalesLine>(NEW_LOCKED_SALES_LINE);
  const currentKey = viewerId !== null && refreshKey != null ? lockedSalesShareKey(viewerId, refreshKey) : null;
  // Kontrol af 2577c811, punkt 1: saldoskift paa tvaers af linjer udledes af den faelles,
  // bekraeftede holdsaldo (#8357: samme holdlaesning som menuens og dashboardets saldo), og
  // den skrives kun her, i en effekt. En linje med en anden, maaske forsinket saldo (fx den
  // skjulte sidemenu paa telefon) flytter intet.
  const teamScope = useDataScope();
  const sharedTeam = teamScope.team as { balance?: unknown } | null;
  const confirmedBalance = teamScope.ready && !teamScope.teamRefreshing && !teamScope.error ? sharedTeam?.balance ?? null : null;
  const confirmedKey = teamScope.scope.viewerId != null && confirmedBalance != null
    ? lockedSalesShareKey(teamScope.scope.viewerId, confirmedBalance)
    : null;
  // Kontrol af 1b846040: linjens minimum udledes i render af den bekraeftede saldo, som den er
  // nu (ren beregning), ikke af lageret, som effekten nedenfor foerst opdaterer bagefter.
  const nextLine = trackLockedSalesLine(store, line, currentKey, confirmedKey);
  if (nextLine !== line) setLine(nextLine);
  useEffect(() => {
    if (confirmedKey !== null) noteConfirmedLockedSalesKey(store, confirmedKey);
  }, [confirmedKey]);
  const { pathname } = useLocation();
  useEffect(() => {
    watchAuth();
    const listener = () => { setVersion((v) => v + 1); };
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (refreshKey == null) return undefined;
    const refresh = () => { void loadLockedSales(refreshKey, { minSeq: line.minSeq }); };
    // En ny besked kan betyde et nyt laast salg eller en refusion: hent altid paa ny.
    // #9369: en skjult fane venter og henter én gang, når den vises.
    const whenSeen = coalesceUntilVisible(() => { void refreshFreshShared(refreshKey); });
    const refreshFresh = whenSeen.call;
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(LOCKED_SALES_REFRESH_EVENT, refreshFresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(LOCKED_SALES_REFRESH_EVENT, refreshFresh);
      whenSeen.cancel();
    };
  // `line` med: hvert skift (nyt loebenummer) foelges af et nyt opslag, saa linjen aldrig
  // bliver staaende som ukendt.
  }, [refreshKey, pathname, line]);
  return {
    data: visibleLockedSales(store, viewerId, refreshKey, nextLine.minSeq),
    known: lockedSalesKnown(store, viewerId, refreshKey, nextLine.minSeq),
  };
}

export function useLockedSales(refreshKey: unknown): LockedSales {
  return useLockedSalesStatus(refreshKey).data;
}

/** "+X CZ$ laast" under en saldo. Intet laast = intet renderes. */
export function LockedSalesLine({ refreshKey, className = "" }: { refreshKey: unknown; className?: string }) {
  const { total } = useLockedSales(refreshKey);
  return <LockedSalesAmount total={total} className={className} />;
}

/** Selve linjen; dashboardet bruger den med useLockedSalesStatus, saa saldoen vises paa een gang. */
export function LockedSalesAmount({ total, className = "" }: { total: number; className?: string }) {
  const { t } = useTranslation("finance");
  if (total <= 0) return null;
  return (
    <p className={`font-mono tabular-nums ${className}`} data-testid="locked-sales-line">
      {t("balance.lockedSales", { value: formatNumber(total) })}
    </p>
  );
}

function endsText(t: { (key: string): string; (key: string, opts: Record<string, unknown>): string }, daysLeft: number | null): string | null {
  const ends = endsInKey(daysLeft);
  if (!ends) return null;
  return ends.count == null ? t(ends.key) : t(ends.key, { count: ends.count });
}

/** Oekonomis boks: een linje pr. laast salg. */
export function LockedSaleEscrowsList({ data }: { data: LockedSales }) {
  const { t } = useTranslation("finance");
  if (data.total <= 0) return null;
  return (
    <Card className="p-0 mb-4" data-testid="locked-sales-box">
      <div className="px-4 pt-3 pb-2 flex items-baseline justify-between gap-3 border-b border-cz-border">
        <p className="text-cz-3 text-xs uppercase tracking-wider">{t("lockedSalesBox.heading")}</p>
        <p className="font-mono tabular-nums text-cz-2 text-sm">{formatNumber(data.total)} CZ$</p>
      </div>
      <ul>
        {data.sales.map((sale, i) => {
          const ends = endsText(t, sale.daysLeft);
          return (
            <li
              key={sale.id}
              className={`px-4 py-2.5 flex items-baseline gap-3 ${i > 0 ? "border-t border-cz-border" : ""}`}
            >
              <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                <span className="block sm:inline text-cz-1 text-sm font-medium">
                  {sale.riders.map((r, ri) => (
                    <span key={r.id}>
                      {ri > 0 ? ", " : null}
                      <RiderLink id={r.id} className="hover:text-cz-accent-t">{r.name}</RiderLink>
                    </span>
                  ))}
                </span>
                {(sale.race || ends) && (
                  <span className="block sm:inline text-cz-3 text-xs">
                    {sale.race ? <RaceLink id={sale.race.id} stage={undefined} state={undefined} className="hover:text-cz-accent-t">{sale.race.name}</RaceLink> : null}
                    {sale.race && ends ? " · " : null}
                    {ends}
                  </span>
                )}
                <span className="block sm:inline sm:ms-auto text-cz-3 text-xs">{t("lockedSalesBox.payout")}</span>
              </div>
              <span className="shrink-0 font-mono tabular-nums text-cz-1 text-sm">{formatNumber(sale.amount)} CZ$</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export default function LockedSaleEscrows({ refreshKey }: { refreshKey: unknown }) {
  const data = useLockedSales(refreshKey);
  return <LockedSaleEscrowsList data={data} />;
}
