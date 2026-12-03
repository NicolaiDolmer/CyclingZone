import { useState, useMemo, useEffect, Suspense } from "react";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
import { useTranslation } from "react-i18next";
import {
  loadPatches, flattenChanges, filterChanges, groupByDay, pickLang, computeNewDays, CATEGORY_META,
  effectiveRollout, filterByRollout, PATCH_NOTES_V2_FLAG, isPatchNotesV2Stage,
} from "../lib/patchNotes.js";
import { loadAnonymousFlags, loadFeatureFlagStages } from "../lib/featureStage.ts";
import { markSeen, useSeenMarkersSynced, readLocalSeenMarker } from "../lib/seenMarkers6515.ts"; // #6515
import { readFlooredMarker } from "../lib/accountFloor8968.ts"; // #8968
import { useDocumentHead } from "../hooks/useDocumentHead.js";
import { documentLang } from "../i18n/languages.js";
import { intlLocale } from "../lib/intlLocale.ts";
import {
  PageHeader, Card, Input, Button, EmptyState, ErrorState, PageLoader, Segmented, Toggle,
  SearchIcon, ChevronDownIcon, ChevronRightIcon,
} from "../components/ui";

const LAST_SEEN_KEY = "cz_patchnotes_last_seen";
const CATEGORIES = ["all", "new", "improved", "fixed"];

// #6014: fast udrulnings-markering pr. change (docs/PATCH_NOTES_RULES.md §2a).
// "live" (for alle) faar ingen chip; de fire andre faar en rolig hairline-chip.
// Aeldre entries bruger stadig `stage: "beta"` (#5422) og laeses som rollout beta.
const ROLLOUT_CHIP = {
  beta: "border-cz-warning/40 text-cz-warning",
  beta_to_live: "border-cz-success/40 text-cz-success",
  switched_on: "border-cz-info/40 text-cz-info",
  event: "border-cz-border text-cz-2",
};

// #6154: en beta-note foelger sin kontakt (effectiveRollout) - er kontakten on for alle, vises "Now live".
function rolloutOf(change, liveFlags) {
  const r = effectiveRollout(change, liveFlags);
  return ROLLOUT_CHIP[r] ? r : null;
}

// Codex (#6837): datoen formateres i spillerens aktive sprog (også fr/es/nl);
// en/da-fallbacken gælder kun valget af patch-note-prosa (pickLang).
function formatDate(iso, language) {
  const d = new Date(`${iso}T00:00:00`);
  const locale = intlLocale(language);
  const text = d.toLocaleDateString(locale, {
    weekday: "long", day: "numeric", month: "long",
  });
  // #7543: kun første bogstav med stort (da: "Mandag 2. november"), ikke hvert ord.
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

// #2849 bølge 4 — migreret til T1 (standard content, max-w-4xl). Kanonisk
// PageHeader, Section-card-recipe for versions-blokkene, EmptyState/ErrorState/
// PageLoader for states. Al ternary-i18n (da ? … : …) erstattet med rigtige
// t()-nøgler i det nye "patchnotes"-namespace (allerede wired i i18n/index.js,
// lazy-loaded — siden er allerede route-lazy, se lib/patchNotes.js).
// #8049: arrivalMarker = "sidst set" fanget af indpakningen ved ankomst (menuen kan nå at
// markere siden som set, mens kontakten hentes). Uden den læses localStorage som altid.
/** @param {{ arrivalMarker?: string | null }} props */
function LegacyPatchNotesPage({ arrivalMarker = undefined }) {
  // #2849 bølge 4: patchnotes-namespacet er IKKE inlinet (lazy via HttpBackend) —
  // `ready` indgår i PageLoader-gaten nedenfor så raw keys aldrig rammer first
  // paint. Se INLINE_EXEMPT i scripts/i18n-check-namespace-inline.mjs.
  const { t, i18n, ready } = useTranslation("patchnotes");
  const lang = i18n.language?.startsWith("da") ? "da" : "en";
  // Per-route head (#5494) — se HelpPage for hvorfor titlen venter på `ready`.
  useDocumentHead({
    title: ready ? t("meta.title") : undefined,
    description: ready ? t("meta.description") : undefined,
    canonical: "https://cyclingzone.org/patch-notes",
    lang: documentLang(i18n.language),
  });

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  // #6717: "Kun beta" er en lille kontakt ved siden af kategorierne; "Nu for alle" er fjernet.
  const [betaOnly, setBetaOnly] = useState(false);
  const rolloutMode = betaOnly ? "beta" : "all";
  const [liveFlags, setLiveFlags] = useState(null);
  const [openDays, setOpenDays] = useState(() => new Set());
  const [openChanges, setOpenChanges] = useState(() => new Set());

  // #2108/#2060: prosaen bundtes ikke længere i JS — hentes on-demand som statisk
  // JSON (dist/patch-notes.json) via loaderen i ../lib/patchNotes.js.
  const [patches, setPatches] = useState(null);
  const [loadError, setLoadError] = useState(false);
  // #2849 bølge 4: reloadToken driver en ægte retry (kanonisk ErrorState kræver
  // en fungerende "Try again"-knap, ikke bare en fejltekst).
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let active = true;
    setLoadError(false);
    loadPatches()
      .then((data) => { if (active) setPatches(data); })
      .catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [reloadToken]);

  // #6154: de anonyme flag hentes én gang; fejler kaldet, læses noterne som skrevet.
  useEffect(() => {
    let active = true;
    loadAnonymousFlags().then((flags) => { if (active) setLiveFlags(flags); }).catch(() => {});
    return () => { active = false; };
  }, []);

  function retryLoad() {
    setPatches(null);
    setReloadToken((n) => n + 1);
  }

  const flat = useMemo(() => flattenChanges(patches || []), [patches]);
  const days = useMemo(
    () => groupByDay(filterByRollout(filterChanges(flat, { lang, category, query }), rolloutMode, liveFlags)),
    [flat, lang, category, query, rolloutMode, liveFlags],
  );

  const [lastSeen, setLastSeen] = useState(() => {
    // #8968: gulvet lægges på igen her; børnene monteres efter at Layout har sendt sit event.
    if (arrivalMarker !== undefined) return readFlooredMarker("patch_notes", arrivalMarker);
    try { return readFlooredMarker("patch_notes", localStorage.getItem(LAST_SEEN_KEY)); } catch { return null; } // #8968
  });
  useSeenMarkersSynced("patch_notes", setLastSeen); // #6515: set paa en anden enhed = ikke "ny"
  const newDays = useMemo(
    () => computeNewDays(days.map((d) => d.date), lastSeen),
    [days, lastSeen],
  );

  // Seneste dato uafhaengigt af filtre (kategori, soegning, udrulning): et filter maa ikke
  // flytte "sidst set" tilbage og faa allerede sete dage til at staa som nye.
  const latestOverall = useMemo(
    () => groupByDay(filterChanges(flat, { lang, category: "all", query: "" }))[0]?.date,
    [flat, lang],
  );
  useEffect(() => {
    // #6515: den fælles skriver (kun fremad + sendes op på brugeren), så læsningen gemmes uanset indlæsnings-rækkefølge.
    if (latestOverall) markSeen("patch_notes", latestOverall);
  }, [latestOverall]);

  const latest = days[0]?.date;
  const filtering = Boolean(query) || category !== "all" || rolloutMode !== "all";
  const isDayOpen = (date) =>
    openDays.has(date) || (date === latest && openDays.size === 0 && !filtering);

  const toggleDay = (date) =>
    setOpenDays((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });

  const toggleChange = (key) =>
    setOpenChanges((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (!ready || (!loadError && patches === null)) {
    // #5494: sidehovedet bliver stående mens listen hentes. Det holder H1'en i
    // den prerendrede server-HTML (patches hentes i en useEffect, som
    // renderToString aldrig kører, så load-tilstanden ER det crawlere ser) —
    // og er samtidig den rigtige T1-loading-tilstand: titlen skal ikke
    // forsvinde og poppe ind igen.
    return (
      <div className="max-w-4xl mx-auto">
        <PageHeader title={t("title", { defaultValue: "Patch notes" })} />
        <PageLoader label={ready ? t("loading.label") : "Loading"} />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-4xl mx-auto">
        {/* KRITISK: h1 skal rendere "Patch notes" uafhængigt af sprog — se
            core-smoke.spec.js. defaultValue er et bevidst sikkerhedsnet i
            tilfælde af at namespace-JSON'en (locales-mappen for patchnotes)
            endnu er tom. */}
        <PageHeader title={t("title", { defaultValue: "Patch notes" })} />
        <ErrorState
          title={t("loadError")}
          description={t("loadErrorBody")}
          action={<Button size="sm" variant="secondary" onClick={retryLoad}>{t("retry")}</Button>}
        />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title={t("title", { defaultValue: "Patch notes" })}
        subtitle={t("subtitle")}
      />

      <div className="mb-3">
        <Input
          type="search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t("search.ariaLabel")}
          placeholder={t("search.placeholder")}
          className="w-full"
        />
      </div>

      {/* #6717: én segment-række (Alle · Nyt · Forbedret · Rettet) + en lille
          "Kun beta"-kontakt, på én linje også på 375 px. Segmenterne krymper
          aldrig (Segmented klipper med overflow-hidden); er skærmen smallere end
          det hele, ombrydes kontakten til næste linje i stedet. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-6">
        <Segmented
          label={t("filter.ariaLabel")}
          value={category}
          onChange={setCategory}
          className="shrink-0"
          options={CATEGORIES.map((cat) => ({ value: cat, label: t(`filter.category.${cat}`) }))}
        />
        <Toggle
          id="patchnotes-beta-only"
          checked={betaOnly}
          onChange={(e) => setBetaOnly(e.target.checked)}
          className="scale-90"
          label={<span className="text-xs text-cz-2 whitespace-nowrap">{t("filter.betaOnly")}</span>}
        />
      </div>

      {days.length === 0 ? (
        <EmptyState
          icon={<SearchIcon size={26} aria-hidden="true" />}
          title={t("empty.title")}
          description={t("empty.description")}
        />
      ) : (
        <div className="flex flex-col gap-[14px]">
          {days.map((day) => {
            const open = isDayOpen(day.date);
            const isNew = newDays.has(day.date);
            const summary = ["new", "improved", "fixed"]
              .filter((cat) => day.categories[cat]?.length)
              .map((cat) => t(`summary.${cat}`, { count: day.categories[cat].length }))
              .join(" · ");
            return (
              <Card
                key={day.date}
                className={`p-4 sm:p-5 ${open ? "border-cz-accent/30" : ""}`}
              >
                <button
                  onClick={() => toggleDay(day.date)}
                  aria-expanded={open}
                  className="w-full flex items-center justify-between gap-3 text-left"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="font-data text-[15px] font-semibold tabular-nums text-cz-1 truncate">
                      {formatDate(day.date, i18n.language)}
                    </span>
                    {isNew && (
                      <span className="text-3xs uppercase bg-cz-accent/10 text-cz-accent-t border border-cz-accent/30 px-2 py-0.5 rounded-cz-pill shrink-0">
                        {t("newBadge")}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <span className="font-data text-2xs uppercase tracking-[.08em] text-cz-3">
                      {summary}
                    </span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className={`w-4 h-4 text-cz-3 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
                    />
                  </span>
                </button>

                {open && (
                  <div className="mt-4 pt-4 border-t border-cz-border space-y-4">
                    {["new", "improved", "fixed"].map((cat) => {
                      const list = day.categories[cat];
                      if (!list || !list.length) return null;
                      const meta = CATEGORY_META[cat];
                      return (
                        <div key={cat}>
                          <div className="flex items-center gap-2 mb-2">
                            <div className={`w-1.5 h-1.5 rounded-cz-pill shrink-0 ${meta.dot}`} />
                            <span className="text-cz-2 text-xs font-semibold uppercase tracking-wider">
                              {t(`category.${cat}`)}
                            </span>
                          </div>
                          <ul className="flex flex-col divide-y divide-cz-border ms-3.5">
                            {list.map((c) => {
                              const v = pickLang(c, lang);
                              const expanded = openChanges.has(c._key);
                              const hasBody = v.body && v.body !== v.title;
                              const rollout = rolloutOf(c, liveFlags);
                              return (
                                <li key={c._key} className="py-[13px] first:pt-0">
                                  <button
                                    onClick={() => hasBody && toggleChange(c._key)}
                                    aria-expanded={hasBody ? expanded : undefined}
                                    className={`w-full flex items-start justify-between gap-2 text-left ${
                                      hasBody ? "" : "cursor-default"
                                    }`}
                                  >
                                    <span className="text-cz-1 text-[13.5px] font-medium leading-snug">
                                      {rollout && (
                                        <span
                                          data-rollout={rollout}
                                          className={`inline-block text-3xs font-semibold uppercase tracking-[.06em] border px-1.5 py-px rounded-cz me-2 align-[2px] whitespace-nowrap ${ROLLOUT_CHIP[rollout]}`}
                                        >
                                          {t(`rollout.${rollout}`)}
                                        </span>
                                      )}
                                      {v.title || v.body}
                                      {v.isFallback && (
                                        <span className="text-cz-3 text-xs ms-1">
                                          ({t(`fallbackLang.${v.lang}`)})
                                        </span>
                                      )}
                                    </span>
                                    {hasBody && (
                                      <ChevronRightIcon
                                        aria-hidden="true"
                                        size={13}
                                        className={`text-cz-3 mt-0.5 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
                                      />
                                    )}
                                  </button>
                                  {expanded && hasBody && (
                                    <p className="text-cz-2 text-sm leading-relaxed mt-1 whitespace-pre-line">{v.body}</p>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <div className="flex flex-col gap-1 text-cz-3 text-xs mt-6">
        <span>{t("footer.rolloutNote")}</span>
        <span>{t("footer.hiddenNote")}</span>
      </div>
    </div>
  );
}

// ── #8049: kontakten patch_notes_v2_8049 vælger siden ─────────────────────────
// off (eller ukendt, eller fejl) = den gamle side ovenfor, uændret. beta/on for
// viewer'en = den nye side (components/patchnotes/), hentet som egen chunk, så den
// gamle side ikke henter et byte mere. Kontakten læses med viewerens login
// (loadFeatureFlagStages); udlogget læses den anonymt, så den kun er tændt ved "on".
// Mens svaret er på vej, vises præcis den gamle sides indlæsning (samme sidehoved
// og samme head), og det er også det, server-renderingen (prerender) ser.
// lazyWithRetry: et forældet chunk efter deploy giver genindlæsning, ikke en render-fejl (#5014).
const PatchNotesV2Page = lazyWithRetry(() => import("../components/patchnotes/PatchNotesV2Page.tsx"));

function usePatchNotesHead() {
  const { t, i18n, ready } = useTranslation("patchnotes");
  useDocumentHead({
    title: ready ? t("meta.title") : undefined,
    description: ready ? t("meta.description") : undefined,
    canonical: "https://cyclingzone.org/patch-notes",
    lang: documentLang(i18n.language),
  });
  return { t, ready };
}

function PatchNotesPending() {
  const { t, ready } = usePatchNotesHead();
  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={t("title", { defaultValue: "Patch notes" })} subtitle={undefined} />
      <PageLoader label={ready ? t("loading.label") : "Loading"} />
    </div>
  );
}

function PatchNotesV2Route({ arrivalMarker }) {
  const { ready } = usePatchNotesHead();
  const [liveFlags, setLiveFlags] = useState(/** @type {Record<string, boolean> | null} */ (null));
  useEffect(() => {
    let active = true;
    loadAnonymousFlags().then((flags) => { if (active) setLiveFlags(flags); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!ready) return <PatchNotesPending />;
  return (
    <Suspense fallback={<PatchNotesPending />}>
      <PatchNotesV2Page liveFlags={liveFlags} initialMarker={arrivalMarker} />
    </Suspense>
  );
}

export default function PatchNotesPage() {
  const [stage, setStage] = useState(/** @type {string | null} */ (null)); // null = ikke kendt endnu
  // "Sidst set" ved ankomst læses FØR kontakten er afgjort: menuen (Layout) markerer siden som
  // set, så snart patch-notes-meta.json er hentet, og det må ikke slukke sidens "nyt"-prikker.
  const [arrivalMarker] = useState(() => readFlooredMarker("patch_notes", readLocalSeenMarker("patch_notes"))); // #8968
  useEffect(() => {
    let active = true;
    loadFeatureFlagStages()
      .then((stages) => { if (active) setStage(stages?.[PATCH_NOTES_V2_FLAG] ?? "off"); })
      .catch(() => { if (active) setStage("off"); });
    return () => { active = false; };
  }, []);
  if (stage === null) return <PatchNotesPending />;
  return isPatchNotesV2Stage(stage) ? <PatchNotesV2Route arrivalMarker={arrivalMarker} /> : <LegacyPatchNotesPage arrivalMarker={arrivalMarker} />;
}
