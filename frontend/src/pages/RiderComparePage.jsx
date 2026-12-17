import { useState, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { applyNameSearch } from "../lib/riderNameSearch";
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import { Flag } from "../components/Flag";
import { formatCz, getRiderMarketValue } from "../lib/marketValues";
import ScoutablePotentiale from "../components/rider/ScoutablePotentiale";
import { useScouting } from "../lib/useScouting";
import { statColor, statStyle } from "../lib/statColor";
import { ABILITY_STATS, ABILITY_SELECT, flattenAbilities } from "../lib/abilities";
import { getBestId } from "../lib/compareStats";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  PageLoader,
  Section,
  SearchIcon,
  StarIcon,
  XIcon,
} from "../components/ui";
import Badge from "../components/ui/Badge.tsx";
import { buttonClass } from "../components/ui/buttonStyles.js";

const MAX_COMPARE = 3;

// #1162: riders-kolonner er klient-læsbare via eksplicit kolonne-GRANT (potentiale
// er server-skjult) — `select=*` afvises af PostgREST, så listen skal være eksplicit.
// #1529: de 14 PCM stat_* er fjernet fra visningen — evnerne hentes via ABILITY_SELECT
// (rider_derived_abilities-join) og flades op på rytter-objektet med flattenAbilities.
const COMPARE_RIDER_COLUMNS = `id, firstname, lastname, birthdate, market_value, base_value,
  prize_earnings_bonus, salary, is_u25, nationality_code, team_id, primary_type, secondary_type`;

// Stat-rækker = de 15 CZ-evner (delt config lib/abilities.js). Korte labels (CLM/TT/…)
// kommer fra ABILITY_SHORT via ABILITY_STATS; fulde navne via rider:racePreview.derived.<key>.
// #1529: erstattede de 14 PCM stat_*-rækker.
const STATS = ABILITY_STATS;

function CompareRiderHeading({ rider, onRemove, t }) {
  return (
    <Section className="text-center">
      {/* P16 (#9447): krydset har en trykflade på 44 × 44 px på telefon og ved grov
          pointer. Fladen er et usynligt pseudo-element (samme mønster som
          RiderNameIcon), så ikon og float er som før, og navnet flyder stadig
          uden om krydset. Ikonet står 12 px fra kortets kant (p-4 minus -me-1/-mt-1),
          så fladen går 12 px mod kanten og 18 px indad: 14 + 12 + 18 = 44 px, uden
          at stikke ud over kortet (ellers vandret overløb i mobilstakken, #7925). */}
      <button
        type="button"
        onClick={() => onRemove(rider.id)}
        aria-label={t("common:a11y.removeFromComparison")}
        className="relative float-right -mt-1 -me-1 text-cz-3 hover:text-cz-2 before:absolute before:content-['']
          [@media(max-width:640px),(pointer:coarse)]:before:-top-3 [@media(max-width:640px),(pointer:coarse)]:before:-end-3
          [@media(max-width:640px),(pointer:coarse)]:before:-bottom-[18px] [@media(max-width:640px),(pointer:coarse)]:before:-start-[18px]"><XIcon size={14} aria-hidden="true" /></button>
      <RiderLink id={rider.id} className="font-bold text-cz-1 text-sm cursor-pointer hover:text-cz-accent-t block">
        {rider.nationality_code && <Flag code={rider.nationality_code} className="me-1" />}{rider.firstname} {rider.lastname}
      </RiderLink>
      <p className="text-cz-3 text-xs mt-1">
        <TeamLink id={rider.team?.id} className="hover:text-cz-accent-t transition-colors">{rider.team?.name || t("compare.teamFree")}</TeamLink>
      </p>
      <p className="font-mono tabular-nums font-bold mt-2 text-sm text-cz-1">{formatCz(getRiderMarketValue(rider))}</p>
      {rider.is_u25 && (
        <Badge className="mt-1" title={t("badges.u25")}>{t("badges.label.u25")}</Badge>
      )}
    </Section>
  );
}

function CompareStatValue({ value, isBest }) {
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1 bg-cz-subtle rounded-cz-pill h-2">
        <div className="h-2 rounded-cz-pill transition-all duration-500"
          style={{
            width: `${Math.round(((value || 0) / 99) * 100)}%`,
            backgroundColor: statColor(value),
            opacity: isBest ? 1 : 0.4,
          }} />
      </div>
      {isBest ? (
        <span className="font-mono tabular-nums text-xs font-extrabold shrink-0 inline-block min-w-[28px] text-center rounded-cz px-1 py-0.5"
          style={statStyle(value)}>{value ?? "—"}</span>
      ) : (
        <span className="font-mono tabular-nums text-xs font-medium w-7 text-right shrink-0"
          style={{ color: statColor(value) }}>{value ?? "—"}</span>
      )}
    </div>
  );
}

function RiderSearch({ onSelect, excluded }) {
  const { t } = useTranslation("rider");
  const [q, setQ] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (q.length < 2) { setResults([]); return; }
    const timeout = setTimeout(async () => {
      setLoading(true);
      let query = supabase
        .from("riders")
        .select("id, firstname, lastname, market_value, team:team_id(name)")
        .eq("is_retired", false)
        .order("market_value", { ascending: false })
        .limit(8);
      query = applyNameSearch(query, q); // #47: token-set match (fornavn + efternavn)
      const { data } = await query;
      setResults((data || []).filter(r => !excluded.includes(r.id)));
      setLoading(false);
    }, 300);
    return () => clearTimeout(timeout);
  }, [q, excluded]);

  return (
    <div className="relative">
      {/* TASTE P20 (#9447): kittets Input i stedet for et håndlavet felt. */}
      <Input
        type="text"
        value={q}
        onChange={e => setQ(e.target.value)}
        placeholder={t("compare.searchPlaceholder")}
        aria-label={t("compare.searchPlaceholder")}
      />
      {(results.length > 0 || loading) && (
        <div className="absolute top-full left-0 right-0 mt-1 bg-cz-card border border-cz-border
          rounded-cz shadow-overlay z-20 overflow-hidden">
          {loading ? (
            <div className="p-3 text-center text-cz-3 text-sm">{t("compare.searching")}</div>
          ) : (
            results.map(r => (
              <div key={r.id}
                className="flex items-center justify-between px-4 py-2.5 hover:bg-cz-subtle
                  cursor-pointer border-b border-cz-border last:border-0"
                onClick={() => { onSelect(r); setQ(""); setResults([]); }}>
                <div>
                  <p className="text-cz-1 text-sm font-medium">{r.firstname} {r.lastname}</p>
                  <p className="text-cz-3 text-xs">{r.team?.name || t("compare.teamFree")}</p>
                </div>
                <span className="text-cz-1 font-mono tabular-nums text-xs font-medium">
                  {formatCz(getRiderMarketValue(r))}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function RiderComparePage() {
  const { t } = useTranslation("rider");
  const [searchParams, setSearchParams] = useSearchParams();
  const scouting = useScouting();
  const [fullRiders, setFullRiders] = useState([]);
  const initialIdsRef = useRef(searchParams.get("ids") || "");
  // #2849 bølge 6 (audit-fund): siden havde INGEN loading-UI for deep-link-hentningen
  // (?ids=uuid1,uuid2) — kortene poppede tavst ind når fetchen landede. `loading`
  // starter kun true når der faktisk er et deep-link at indløse, så en almindelig
  // tom besøg (ingen ?ids=) ikke viser en unødvendig spinner-flash.
  const [loading, setLoading] = useState(() => Boolean(searchParams.get("ids")));
  const [loadError, setLoadError] = useState(false);
  // Retry-token for ErrorState's "Try again" — samme mønster som PatchNotesPage.
  const [reloadToken, setReloadToken] = useState(0);

  // Deep-link: load ?ids=uuid1,uuid2 on mount (snapshot — does not refetch when URL changes).
  useEffect(() => {
    const raw = initialIdsRef.current;
    if (!raw) return;
    const ids = raw.split(",").map(s => s.trim()).filter(Boolean).slice(0, MAX_COMPARE);
    if (ids.length === 0) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    (async () => {
      try {
        const { data, error } = await supabase
          .from("riders")
          .select(`${COMPARE_RIDER_COLUMNS}, team:team_id(id, name), ${ABILITY_SELECT}`)
          .in("id", ids);
        if (error) throw error;
        if (cancelled) return;
        const ordered = ids
          .map(id => (data || []).find(r => r.id === id))
          .filter(Boolean)
          .map(flattenAbilities);
        setFullRiders(ordered);
      } catch (e) {
        if (!cancelled) {
          console.error("RiderComparePage: failed to load compared riders", e);
          setLoadError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [reloadToken]);

  function retryInitialLoad() {
    setReloadToken(n => n + 1);
  }

  // Sync URL whenever the selected riders change so the view is shareable/back-navigable.
  useEffect(() => {
    const ids = fullRiders.map(r => r.id).join(",");
    const current = searchParams.get("ids") || "";
    if (ids === current) return;
    const next = new URLSearchParams(searchParams);
    if (ids) next.set("ids", ids); else next.delete("ids");
    setSearchParams(next, { replace: true });
  }, [fullRiders, searchParams, setSearchParams]);

  async function addRider(rider) {
    if (fullRiders.length >= MAX_COMPARE) return;
    if (fullRiders.find(r => r.id === rider.id)) return;

    const { data } = await supabase
      .from("riders")
      .select(`${COMPARE_RIDER_COLUMNS}, team:team_id(id, name), ${ABILITY_SELECT}`)
      .eq("id", rider.id)
      .single();
    if (data) setFullRiders(prev => [...prev, flattenAbilities(data)]);
  }

  function removeRider(id) {
    setFullRiders(prev => prev.filter(r => r.id !== id));
  }

  // #5316: uafgjort (alle sammenlignede har samme værdi) skal ikke fremhæve
  // den første rytter — delt tie-break-logik i lib/compareStats.js.
  function getBestForStat(statKey) {
    return getBestId(fullRiders, statKey);
  }

  // #2849 bølge 6 (audit-fund): side-gate med reserveret højde (PageLoader minHeight
  // 60vh) — erstatter den manglende loading-UI der lod deep-link-kortene poppe ind
  // tavst. Samme mønster som RacesPage/HallOfFamePage: early return FØR containeren.
  if (loading) return <PageLoader label={t("compare.loadingAria")} />;

  // Terminal, retry-bar fejl ved en fejlet deep-link-hentning — header forbliver
  // synlig, ErrorState erstatter kun body (samme anatomi som PatchNotesPage).
  if (loadError) {
    return (
      <div className="max-w-4xl mx-auto">
        <PageHeader title={t("compare.title")} subtitle={t("compare.subtitle")} />
        <ErrorState
          title={t("compare.loadErrorTitle")}
          description={t("compare.loadErrorBody")}
          action={<Button variant="secondary" size="sm" onClick={retryInitialLoad}>{t("compare.retry")}</Button>}
        />
      </div>
    );
  }

  const showPotential = fullRiders.some(r => scouting.estimateFor(r.id) !== null);

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={t("compare.title")} subtitle={t("compare.subtitle")} />

      {/* Search */}
      {fullRiders.length < MAX_COMPARE && (
        <div className="mb-5">
          <RiderSearch onSelect={addRider} excluded={fullRiders.map(r => r.id)} />
        </div>
      )}

      {fullRiders.length === 0 ? (
        <EmptyState
          icon={<SearchIcon size={26} aria-hidden="true" />}
          title={t("compare.emptyTitle")}
          description={t("compare.emptyBody")}
          action={
            // PT L95 (#9447): ÉN handling = sektionens primary, size sm. Siden har
            // ingen anden gold primary, så dette er sidens eneste.
            <Link to="/riders" className={buttonClass({ variant: "primary", size: "sm" })}>
              {t("compare.emptyCta")}
            </Link>
          }
        />
      ) : (
        <div className="@container/comparison">
          <div className="space-y-5 @min-[40rem]/comparison:hidden" data-testid="compare-mobile-stack">
            {fullRiders.map(rider => (
              <article key={rider.id} className="min-w-0 space-y-2" data-testid="compare-rider-card"
                aria-label={`${rider.firstname} ${rider.lastname}`}>
                <CompareRiderHeading rider={rider} onRemove={removeRider} t={t} />
                <Card className="overflow-hidden">
                  <dl>
                    {showPotential && (
                      <div data-testid="compare-potential-row"
                        className="grid grid-cols-2 items-center gap-2 py-3 px-4 border-b border-cz-border bg-cz-accent/10">
                        <dt className="flex min-w-0 items-center gap-2 text-cz-2 text-sm font-medium">
                          <StarIcon size={14} className="text-cz-3 shrink-0" aria-hidden="true" />{t("compare.potential")}
                        </dt>
                        <dd className="min-w-0"><ScoutablePotentiale rider={rider} scouting={scouting} /></dd>
                      </div>
                    )}
                    {STATS.map(stat => (
                      <div key={stat.key} className="grid grid-cols-2 items-center gap-2 py-2 px-4 border-b border-cz-border last:border-0">
                        <dt className="min-w-0 text-cz-2 text-sm">{t(`racePreview.derived.${stat.key}`)}</dt>
                        <dd className="min-w-0"><CompareStatValue value={rider[stat.key]} isBest={rider.id === getBestForStat(stat.key)} /></dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              </article>
            ))}
          </div>
          <div className="hidden overflow-x-auto pb-1 @min-[40rem]/comparison:block">
            {/* Rider headers */}
            <div className="grid gap-3 mb-5" style={{ gridTemplateColumns: `200px repeat(${fullRiders.length}, minmax(120px, 1fr))` }}>
              <div /> {/* Empty cell for label column */}
              {fullRiders.map((r) => (
                <CompareRiderHeading key={r.id} rider={r} onRemove={removeRider} t={t} />
              ))}
            </div>

            {/* Stats comparison — dense per-rider grid (T2 table-wrap recipe: rounded-cz
                wrap + hairline dividers) rather than the T1 Section padding recipe, so
                rows keep their full-bleed hairline rules edge-to-edge on the card. */}
            <Card className="overflow-hidden">
              {/* Potentiale row */}
              {showPotential && (
                <div data-testid="compare-potential-row"
                  className="grid items-center py-3 px-4 border-b border-cz-border bg-cz-accent/10"
                  style={{ gridTemplateColumns: `200px repeat(${fullRiders.length}, minmax(120px, 1fr))` }}>
                  <div className="flex items-center gap-2">
                    <StarIcon size={14} className="text-cz-3 shrink-0" aria-hidden="true" />
                    <span className="text-cz-2 text-sm font-medium">{t("compare.potential")}</span>
                  </div>
                  {fullRiders.map(r => (
                    <div key={r.id} className="px-2">
                      <ScoutablePotentiale rider={r} scouting={scouting} />
                    </div>
                  ))}
                </div>
              )}
              {STATS.map((stat) => {
                const bestId = getBestForStat(stat.key);
                return (
                  <div key={stat.key}
                    className="grid items-center py-3 px-4 border-b border-cz-border last:border-0"
                    style={{ gridTemplateColumns: `200px repeat(${fullRiders.length}, minmax(120px, 1fr))` }}>
                    <div className="flex items-center gap-2">
                      <span className="text-cz-3 font-mono text-3xs w-9 text-center">{stat.label}</span>
                      <span className="text-cz-2 text-sm">{t(`racePreview.derived.${stat.key}`)}</span>
                    </div>
                    {fullRiders.map(r => (
                      <div key={r.id} className="px-2">
                        <CompareStatValue value={r[stat.key]} isBest={r.id === bestId} />
                      </div>
                    ))}
                  </div>
                );
              })}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
