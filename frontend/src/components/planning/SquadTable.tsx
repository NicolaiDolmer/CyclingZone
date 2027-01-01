// #7535 · Trup-tabellen (Squad-visningen). Kolonnerne er wireframets (ejervalg 16/11, punkt 7): vaelg,
// rytter, status, rolle i loebet, type, rating, form, traethed, belastning og rute-match. Hver kolonne
// sorterer (cybersimon 2/11). Standardsortering er rute-match for hele loebet.
//
// Rute-match staar som tal paa ratingens gradient-plade (statColor), uden bjaelke og uden guld. Hvornaar
// rytteren formtopper staar ved Form. Topper han i netop dette loeb, eller er han i formhul her, staar det i
// Status (ejer 23/12). "Belastning" er et ord (let/mellem/haard, punkt 5).
//
// Mobil (punkt 2, kompakt): navnecellen (afkrydsning, navn, rolle som lille vaelger eller typen) og de
// tal-kolonner spilleren har valgt i chip-raekken (hoejst tre), med kolonneoverskrifter. Ingen vandret scroll.
//
// #8419 (ejer 26/11): ingen forklaringstekst over tabellen; hver kolonne har et ?-ikon med en kort forklaring
// (resten staar i Hjaelp). Match kan gaelde én etape (vaelgeren over tabellen); overskriften siger hvilken.
// Ingen smaa versaler (TASTE): overskrifter og maerker staar i almindelig skrift.
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SortableTh, Select, StarIcon, AlertTriangleIcon, RiderNameCell, RiderBadges, Flag, isU23, injuryTimeLeft, statPlateStyle, RIDER_TYPE_KEYS } from "./primitives.ts";
import { formatShortDate } from "./planningUi.tsx";
import { intlLocale } from "../../lib/intlLocale.ts";
import TableTitleBar from "../ui/TableTitleBar.tsx";
import TooltipBase from "../ui/Tooltip.jsx";
import RiderTypeBadge from "../rider/RiderTypeBadge.jsx";
import { OPTIONAL_COLUMNS, readColumnsPref, toggleOptionalColumn, writeColumnsPref, type OptionalColumn } from "./squadColumns.ts";
import { injuryFitAgainDate } from "../../lib/injuryExplain.ts";
import { roleHint } from "../../lib/roleHint.js";
import { fitTier } from "../../lib/raceHubLogic.js";
import type { RiderDetail, SeasonLoad } from "../../lib/planningWorkbenchData.ts";
import {
  availableRoles,
  roleOf,
  DEFAULT_MOBILE_COLUMNS,
  type LoadWord,
  type MobileColumn,
  type FormMark,
  type PeakNext,
  type RoleKey,
  type Selection,
  type SquadRow,
  type SquadSort,
  type SquadSortKey,
} from "../../lib/planningWorkbench.ts";

// TASTE: 5 px radius (rounded-cz) paa alle smaa maerker, ingen piller.
const CHIP =
  "inline-flex items-center justify-center text-2xs font-semibold leading-none px-1.5 py-0.5 rounded-cz shrink-0";
const NEUTRAL = "bg-cz-subtle text-cz-2 border border-cz-border";
const TYPES = new Set(RIDER_TYPE_KEYS);
/** Kan rytteren ikke vaelges til eller fra, skal grunden kunne ses (#9504). */
const lockedRow = (row: SquadRow) => !row.selectable || row.trainNowLocked;
/** En optaget rytter, der kan flyttes hertil, siger ogsaa, hvor han staar. */
const reasonRow = (row: SquadRow) => lockedRow(row) || row.movable === true;
const Tooltip = TooltipBase as unknown as (props: Record<string, unknown>) => any;

export function HelpGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  );
}

/** ?-ikonet ved en kolonne (#8419 punkt 9): kort forklaring i en boble; tryk eller hover viser den. */
export function ColumnHelp({ text, column }: { text: ReactNode; column: string }) {
  const { t } = useTranslation("planning");
  return (
    <Tooltip label={text}>
      <button
        type="button"
        aria-label={t("squad.helpAria", { column })}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-cz-3 hover:text-cz-1"
        data-testid="planning-column-help"
      >
        <HelpGlyph />
      </button>
    </Tooltip>
  );
}

/** Rytteren topper i loebet eller er i formhul her (ejer 23/12, A: paa rytterens linje). */
function FormMarkBadge({ mark }: { mark: FormMark }) {
  const { t } = useTranslation("planning");
  if (mark.kind === "peak") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-2xs leading-none text-cz-accent-t" data-testid="planning-form-mark">
        <StarIcon size={11} aria-hidden="true" className="shrink-0" />
        {t("status.peakHere")}
      </span>
    );
  }
  return (
    <Tooltip label={mark.points != null ? t("status.dipTitlePoints", { points: mark.points }) : t("status.dipTitle")}>
      <button type="button" className="relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-2xs leading-none text-cz-warning after:absolute after:inset-x-0 after:-inset-y-4 wide-table:after:hidden" data-testid="planning-form-mark">
        <AlertTriangleIcon size={11} aria-hidden="true" className="shrink-0" />
        {t("status.dipHere")}
      </button>
    </Tooltip>
  );
}

function StatusCell({ row, detail, seasonYear, trainNowLabel, mark, picked = false, compact = false, crowded = false, reasonOnly = false, inline = false }: { row: SquadRow; picked?: boolean; detail?: RiderDetail; seasonYear: number | null; trainNowLabel?: string; mark?: FormMark; compact?: boolean; crowded?: boolean; reasonOnly?: boolean; inline?: boolean }) {
  const { t } = useTranslation("planning");
  const { t: tRider, i18n } = useTranslation("rider");
  const { t: tRaces } = useTranslation("races");
  // U23 som paa holdsiden (RiderBadges "u23", samme aldersregel); skadet med "Rask igen <dato>" som paa rytterprofilen.
  const u23 = !reasonOnly && detail ? isU23(detail.birthdate, seasonYear) : false;
  const fitAgain = row.injured && detail ? injuryFitAgainDate(detail.injuredUntil) : null;
  // Valgt her, men i et andet loeb: serveren flytter ham ved gem.
  const busyText = row.busyIn ? t(row.movable && picked ? "status.moves" : "status.busy", { race: row.busyIn }) : null;
  const approx = detail ? injuryTimeLeft({ injured_until: detail.injuredUntil, injury_race_days_left: detail.injuryRaceDaysLeft }).unit === "race_day" : false;
  return (
    // Paa pc staar maerker og "Rask igen <dato>" paa én linje (ejer 14/11); paa mobil maa de bryde under navnet.
    // Kun naar tabellen ellers ville rulle vandret (crowded), bryder en raekke med mange maerker.
    <span className={`inline-flex flex-wrap items-center gap-1 wide-table:flex ${crowded ? "wide-table:w-max wide-table:max-w-[14.5rem]" : "wide-table:flex-nowrap"}`}>
      <RiderBadges badges={[u23 && "u23"]} />
      <RiderBadges badges={[row.injured && "injured"]} appearance="badge" />
      {row.outgoing && (
        <Tooltip label={tRaces("racehub.lockOutgoing")}>
          <button type="button" aria-label={tRaces("racehub.lockOutgoing")} className="relative inline-flex after:absolute after:inset-x-0 after:-inset-y-4 wide-table:after:hidden" data-testid="planning-outgoing">
            <RiderBadges badges={["outgoing"]} appearance="badge" />
          </button>
        </Tooltip>
      )}
      {fitAgain && (() => {
        const date = formatShortDate(fitAgain, i18n.language, false);
        // Datoen holdes samlet, naar teksten bryder.
        const full = tRider(approx ? "condition.fitAgainApprox" : "condition.fitAgain", { date: date.replace(/ /g, "\u00a0") });
        // Trang tabel: kun datoen (hele teksten i titlen), saa tabellen bliver i kortet. Kun crowded: grunden paa to linjer.
        return (
          <span className={`text-2xs text-cz-3 ${crowded ? "max-w-[4.5rem] text-left leading-none" : "whitespace-nowrap leading-tight"}`} data-testid="planning-fit-again" title={full}>
            {compact && !reasonOnly ? date : full}
          </span>
        );
      })()}
      {row.overAge && <span className={`${CHIP} ${NEUTRAL}`}>{t("status.overAge")}</span>}
      {row.trainNowLocked && <span className={`${CHIP} ${NEUTRAL}`}>{trainNowLabel ?? t("status.trainNow")}</span>}
      {row.busyIn && (
        inline ? (
          // Telefonen: hele loebsnavnet, over flere linjer om noedvendigt.
          <span className="inline-block rounded-cz border border-cz-border bg-cz-subtle px-1.5 py-0.5 text-2xs leading-tight text-cz-2">
            {busyText}
          </span>
        ) : (
          // Paa pc staar loebets navn paa sin egen linje (#8419, ejer 29/12). Foerste linje har altid plads til baade "Koerer"
          // og "Flyttes fra", saa et kryds ikke flytter kolonnerne. Et meget langt navn afkortes ved samme bredde som foer, saa kolonnen aldrig er bredere; hele navnet staar i boblen.
          <Tooltip label={t(row.movable ? "status.movesTitle" : "status.busyTitle", { race: row.busyIn })}>
            <button type="button" className={`inline-block ${compact ? (reasonOnly ? "max-w-[8rem]" : "max-w-[6.5rem]") : "max-w-[10rem]"} rounded-cz border border-cz-border bg-cz-subtle px-1.5 pt-px text-left text-2xs leading-none text-cz-2`} data-testid="planning-busy-race">
              <span
                className="block whitespace-nowrap after:invisible after:block after:h-0 after:overflow-hidden after:content-[attr(data-other)]"
                data-other={row.movable ? t(picked ? "status.busyShort" : "status.movesShort") : undefined}
              >
                {t(row.movable && picked ? "status.movesShort" : "status.busyShort")}
              </span>
              <span className="block truncate pb-px">{row.busyIn}</span>
            </button>
          </Tooltip>
        )
      )}
      {mark && <FormMarkBadge mark={mark} />}
    </span>
  );
}

function FatigueCell({ value, compact }: { value: number | null; compact: boolean }) {
  if (value == null) return <span className="text-cz-3">-</span>;
  return (
    <span className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
      {!compact && <span aria-hidden="true" className="hidden h-1 bg-cz-3/50 wide-table:block" style={{ width: `${Math.max(2, Math.min(20, value * 0.2))}px` }} />}
      <span className="tabular-nums">{value}</span>
    </span>
  );
}

/** Rute-match paa ratingens gradient-plade (punkt 7): samme farver som ratings, intet guld, ingen bjaelke. */
export function RouteMatchPlate({ value }: { value: number | null }) {
  const { t } = useTranslation("races");
  if (value == null) return <span className="text-cz-3">-</span>;
  // Tallets ord (Staerk, Middel, Svag) ved hover og for skaermlaesere, som paa dags-tavlen (FitBar).
  const tier = fitTier(value);
  const label = tier ? `${t("racehub.fit.label")} ${value} · ${t(`racehub.fit.${tier}`)}` : undefined;
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      title={label}
      className="inline-flex min-w-[2.125rem] items-center justify-center rounded-cz px-1 py-0.5 font-data text-[13px] font-semibold leading-none tabular-nums"
      style={statPlateStyle(value, { scale: "rating" })}
      data-testid="planning-route-match"
    >
      {value}
    </span>
  );
}

/** Belastningen som ord (punkt 5). Haard staar i advarselsfarven. */
function LoadCell({ value }: { value: LoadWord | null | undefined }) {
  const { t } = useTranslation("planning");
  if (!value) return <span className="text-cz-3">-</span>;
  const tone = value === "hard" ? "font-semibold text-cz-warning" : value === "medium" ? "text-cz-1" : "text-cz-2";
  return (
    <span className={`whitespace-nowrap text-[13px] ${tone}`} data-testid="planning-load" data-load={value}>
      {t(`squad.loadWord.${value}`)}
    </span>
  );
}

/** Dato som tal (fx 22.11.), saa formtop-maerket under formtallet er smalt. */
function numericDate(date: string, language: string): string {
  try {
    return new Intl.DateTimeFormat(intlLocale(language), { day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  } catch {
    return date;
  }
}

/** Rytterens naeste formtop ved Form (punkt 7): kort dato, hele navnet og dagene i titlen. */
function PeakMark({ peak }: { peak: PeakNext }) {
  const { t, i18n } = useTranslation("planning");
  return (
    <span
      className="whitespace-nowrap font-data text-3xs tabular-nums text-cz-3"
      title={t("squad.peakTitle", { race: peak.name, date: formatShortDate(peak.date, i18n.language), count: peak.days })}
      data-testid="planning-peak-mark"
    >
      {t("squad.peakShort", { date: numericDate(peak.date, i18n.language) })}
    </span>
  );
}

interface SquadTableProps {
  /** "Traenede i dag" / "Traenede foer": teksten foelger dagen for Traen nu (#7558, #9504). */
  trainNowLabel?: string;
  rows: SquadRow[];
  /** Saa mange af de foerste raekker er den valgte trup: en tydeligere streg skiller dem fra resten. */
  squadRows?: number;
  /** Loebets handlinger i en raekke lige under den valgte trup. Kun naar truppen staar samlet oeverst (squadRows). */
  squadActions?: ReactNode;
  /** En linje oeverst i truppen paa telefon, foer foerste rytter. */
  lead?: string | null;
  selection: Selection;
  sort: SquadSort;
  onSort: (key: SquadSortKey) => void;
  readOnly: boolean;
  sprintLeaderAllowed: boolean;
  onToggle: (riderId: string) => void;
  onRole: (riderId: string, role: RoleKey) => void;
  /** Nation, foedselsdato og skadesdato pr. rytter (riders + rider_condition). */
  details?: Map<string, RiderDetail>;
  /** Saeson-belastning pr. rytter, samme tal som rytter-chippen paa /planning. */
  seasonLoad?: Record<string, SeasonLoad>;
  seasonYear?: number | null;
  /** Kolonnen "Belastning" (ord); vises ikke, naar modellen er slukket. */
  showLoad?: boolean;
  /** Rytterens naeste formtop (fra Formtop-board'et). */
  peakNext?: Map<string, PeakNext>;
  /** Hvem der topper eller er i formhul i netop dette loeb. */
  formMarks?: Map<string, FormMark>;
  /** Mobilens valgte tal-kolonner (chip-raekken). */
  mobileColumns?: MobileColumn[];
  /** Match gaelder én etape (#8419): etapens navn under overskriften; null = hele loebet. */
  matchLabel?: string | null;
  /** Terraenet, der fylder mest i loebet: rollens forklaring i boblen. */
  terrain?: string | null;
}

export default function SquadTable({
  rows,
  squadRows = 0,
  squadActions = null,
  lead = null,
  selection,
  sort,
  onSort,
  readOnly,
  sprintLeaderAllowed,
  onToggle,
  onRole,
  details,
  seasonLoad,
  seasonYear = null,
  showLoad = false,
  peakNext,
  formMarks,
  mobileColumns = DEFAULT_MOBILE_COLUMNS,
  matchLabel = null,
  terrain = null,
  trainNowLabel,
}: SquadTableProps) {
  const { t } = useTranslation("planning");
  const { t: tRaces } = useTranslation("races");
  const { t: tTypes } = useTranslation("riderTypes");
  const picked = new Set(selection.riderIds);
  const roles = availableRoles(sprintLeaderAllowed);
  const typeLabel = (type: string | null | undefined) => (type && TYPES.has(type) ? tTypes(`types.${type}`) : null);

  // Uden vandret scroll paa pc (ejer 14/11): har tabellen ikke plads i kortet, falder pynten vaek (foerst
  // traethedsbjaelken og saeson-belastningen ved navnet). Tallene staar altid. Bredden med pynt huskes,
  // saa den kommer igen, naar der bliver plads (fx naar loebslisten skjules).
  const wrapRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const fullWidth = useRef(0);
  // Naeste trin: er der stadig ikke plads (ca. 640-1100 px), flytter Type ind under navnet, saa Rating, Form og Match kan ses uden at rulle.
  const [tight, setTight] = useState(false);
  const compactWidth = useRef(0);
  // Sidste trin: kun naar tabellen stadig ville rulle vandret, bryder raekker med mange maerker.
  const [crowded, setCrowded] = useState(false);
  const tightWidth = useRef(0);
  // Raekken med loebets handlinger spaender praecis over de kolonner, der vises (de skjules med CSS, saa de taelles).
  const [visibleColumns, setVisibleColumns] = useState(1);
  const countColumns = () => {
    const heads = [...(wrapRef.current?.querySelectorAll("thead th") ?? [])];
    setVisibleColumns(Math.max(1, heads.filter((h) => getComputedStyle(h).display !== "none").length));
  };
  useLayoutEffect(countColumns);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const [optional, setOptional] = useState<OptionalColumn[]>(readColumnsPref);
  const shown = (key: OptionalColumn) => optional.includes(key);
  // #9504: er en rytter laast, vises Status-kolonnen med grunden, ogsaa naar spilleren har skjult den; saa
  // staar grunden paa raekkens ene linje. Alder og andre maerker kommer kun med, naar kolonnen er valgt til.
  const showStatus = shown("status") || rows.some((row) => reasonRow(row) || formMarks?.has(row.id));
  const optionalKeys = OPTIONAL_COLUMNS.filter((c) => c !== "load" || showLoad);
  const shape = `${rows.length}|${showLoad ? 1 : 0}|${optional.join(",")}|${showStatus ? 1 : 0}|${formMarks?.size ?? 0}`;
  const lastShape = useRef(shape);
  useLayoutEffect(() => {
    const box = wrapRef.current;
    const table = box?.firstElementChild as HTMLElement | null;
    if (!box || !table) return undefined;
    // Andre kolonner = en anden fuld bredde: maal forfra, saa pynten kommer igen, naar der er plads.
    if (lastShape.current !== shape) {
      lastShape.current = shape;
      if (compact) {
        fullWidth.current = 0;
        compactWidth.current = 0;
        setCrowded(false);
        setTight(false);
        setCompact(false);
        return undefined;
      }
    }
    const check = () => {
      countColumns();
      if (!compact) {
        if (table.scrollWidth > box.clientWidth + 1) {
          fullWidth.current = table.scrollWidth;
          setCompact(true);
        }
      } else if (box.clientWidth >= fullWidth.current) {
        setCrowded(false);
        setTight(false);
        setCompact(false);
      } else if (!tight) {
        if (table.scrollWidth > box.clientWidth + 1) {
          compactWidth.current = table.scrollWidth;
          setTight(true);
        }
      } else if (box.clientWidth >= compactWidth.current) {
        setCrowded(false);
        setTight(false);
      } else if (!crowded) {
        if (table.scrollWidth > box.clientWidth + 1) {
          tightWidth.current = table.scrollWidth;
          setCrowded(true);
        }
      } else if (box.clientWidth >= tightWidth.current) {
        setCrowded(false);
      }
    };
    check();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(box);
    // Flag, skadesdato, loebsdage og formtop kommer efter tabellen: ogsaa et bredere indhold skal maales, ikke kun rammen.
    ro.observe(table);
    return () => ro.disconnect();
  }, [compact, tight, crowded, shape]);

  // Paa mobil staar kun de valgte tal-kolonner; paa pc alle.
  const onMobile = (key: MobileColumn) => (mobileColumns.includes(key) ? "table-cell" : "hidden wide-table:table-cell");
  // Luft til kortets kant (ejer 14/11): foerste og sidste kolonne faar kortets egen indrykning paa pc.
  const edge = (key: SquadSortKey) => (key === "pick" ? (compact ? "wide-table:ps-3" : "wide-table:ps-4") : key === "routeMatch" ? "pe-3 wide-table:pe-4" : "");
  // Valgfri kolonne paa pc: skjult som standard (kolonnevaelgeren); mobilen styres af chip-raekken.
  const optionalOnPc = (key: OptionalColumn, mobile: boolean) => `${mobile ? "table-cell" : "hidden"} ${shown(key) ? "wide-table:table-cell" : "wide-table:hidden"}`;
  // Overskrifterne staar paa én linje (nowrap); de laengste har en kort tekst, og hele ordet staar i title.
  // ?-ikonet (punkt 9) staar ved hver overskrift paa pc. Paa telefon og i en trang tabel er der ét ?-ikon ved
  // "Rytter", som folder alle forklaringerne ud. Rollerne staar side om side begge steder, saa de kan sammenlignes, foer man vaelger.
  const rolesHelp = terrain ? (
    <span className="mt-1.5 block" data-testid="planning-roles-help">
      {roles.map((role) => (
        <span key={role} className="mt-1 block">
          <span className="font-semibold">{t(`role.${role}`)}:</span> {tRaces(roleHintKey(role, terrain))}
        </span>
      ))}
    </span>
  ) : null;
  const helpFor = (key: SquadSortKey, label: string) =>
    compact ? null : (
      <span className="hidden wide-table:inline-flex">
        <ColumnHelp text={key === "role" && rolesHelp ? <>{t("squad.help.role")}{rolesHelp}</> : t(`squad.help.${key}`)} column={label} />
      </span>
    );
  const th = (key: SquadSortKey, label: ReactNode, { numeric = true, visibility = "hidden wide-table:table-cell", title, help = null }: { numeric?: boolean; visibility?: string; title?: string; help?: ReactNode } = {}) => (
    <SortableTh
      key={key}
      sortKey={key}
      sort={sort.key}
      sortDir={sort.dir}
      onSort={onSort}
      title={title}
      help={help}
      className={`whitespace-nowrap align-bottom px-1.5 py-2 font-data text-xs font-semibold leading-tight text-cz-3 wide-table:px-1.5 ${numeric ? "text-right" : "text-left"} bg-cz-subtle ${visibility} ${edge(key)}`}
    >
      {label}
    </SortableTh>
  );
  const roleClass = `h-[26px] py-0! ${compact ? "min-w-[6.6875rem] ps-1.5! pe-[1.1875rem]!" : "min-w-[8rem]"}`;
  const td = "px-1.5 py-[7px] wide-table:py-[3px] font-data text-[13px] tabular-nums";

  return (
    <>
    {/* Kolonnevaelger kun paa pc; mobilens tal-kolonner vaelges i chip-raekken over tabellen. */}
    <div className="hidden wide-table:block" data-testid="planning-squad-columns-bar">
      <TableTitleBar
        page="planning-squad"
        columns={{
          count: optionalKeys.filter(shown).length,
          total: optionalKeys.length,
          items: optionalKeys.map((key) => ({ key, label: t(`squad.${key}`), checked: shown(key) })),
          onToggle: (key) => {
            const next = toggleOptionalColumn(optional, key as OptionalColumn);
            setOptional(next);
            writeColumnsPref(next);
          },
        }}
      />
    </div>
    {helpOpen && (
      <div id={helpId} className={`border-t border-cz-border bg-cz-subtle px-4 py-2.5 text-xs leading-relaxed text-cz-2 ${compact ? "" : "wide-table:hidden"}`} data-testid="planning-table-help">
        {(["routeMatch", "form", "rating", "fatigue", ...(showLoad ? ["load"] : []), "type", "status", "role"] as const).map((key) => (
          <p key={key} className="mt-1 first:mt-0">
            <span className="font-semibold text-cz-1">{t(`squad.${key}`)}:</span> {t(`squad.help.${key}`)}
          </p>
        ))}
        {rolesHelp}
      </div>
    )}
    <div
      ref={wrapRef}
      className={`@container/squad overflow-x-clip wide-table:overflow-x-auto ${compact ? "[&_td]:px-1 [&_th]:px-1 wide-table:[&_td:first-child]:ps-3 wide-table:[&_th:first-child]:ps-3 wide-table:[&_td:last-child]:pe-3 wide-table:[&_th:last-child]:pe-3" : ""}`}
      data-testid="planning-squad-table"
      data-compact={compact ? "true" : undefined}
      data-tight={tight ? "true" : undefined}
      data-crowded={crowded ? "true" : undefined}
    >
      {/* Telefoner under 390 px: taettere kolonner, saa Match staar helt inde i kortet. */}
      <table data-sortable className="w-full border-collapse @max-[22rem]/squad:[&_td]:px-0.5 @max-[22rem]/squad:[&_th]:px-0.5 @max-[22rem]/squad:[&_th]:whitespace-normal">
        <thead>
          {/* Hver kolonne sorterer: th() bygger en SortableTh med onSort (guard: tableSortIntent.test.js). */}
          <tr>
            {th("pick", compact ? <span className="sr-only">{t("squad.pick")}</span> : t("squad.pick"), { numeric: false, title: t("squad.pick") })}
            {th("name", t("squad.rider"), {
              numeric: false,
              visibility: "table-cell",
              // Telefonen har afkrydsningen i navnecellen: her samles de valgte ryttere oeverst.
              help: (
                <>
                <button
                  type="button"
                  aria-pressed={sort.key === "pick"}
                  onClick={() => onSort("pick")}
                  className={`relative ms-2 px-1 after:absolute after:-inset-x-2 after:-inset-y-3 wide-table:hidden ${sort.key === "pick" ? "text-cz-1 underline underline-offset-4" : ""}`}
                  data-testid="planning-sort-picked"
                >
                  {t("squad.pick")}
                </button>
                <button
                  type="button"
                  aria-expanded={helpOpen}
                  aria-controls={helpOpen ? helpId : undefined}
                  aria-label={t("squad.helpAria", { column: t("squad.columns") })}
                  onClick={() => setHelpOpen((v) => !v)}
                  className={`relative ms-1.5 inline-flex h-4 w-4 shrink-0 items-center justify-center after:absolute after:-inset-3.5 hover:text-cz-1 ${helpOpen ? "text-cz-1" : "text-cz-3"} ${compact ? "" : "wide-table:hidden"}`}
                  data-testid="planning-table-help-toggle"
                >
                  <HelpGlyph />
                </button>
                </>
              ),
            })}
            {th("status", t("squad.status"), { numeric: false, visibility: showStatus ? "hidden wide-table:table-cell" : "hidden", help: helpFor("status", t("squad.status")) })}
            {th("role", t("squad.role"), { numeric: false, help: helpFor("role", t("squad.role")) })}
            {th("type", t("squad.type"), { numeric: false, visibility: tight ? "hidden" : undefined, help: helpFor("type", t("squad.type")) })}
            {th("rating", t("squad.short.rating"), { visibility: onMobile("rating"), title: t("squad.rating"), help: helpFor("rating", t("squad.rating")) })}
            {th("form", t("squad.form"), { visibility: onMobile("form"), help: helpFor("form", t("squad.form")) })}
            {th("fatigue", t("squad.short.fatigue"), { visibility: optionalOnPc("fatigue", mobileColumns.includes("fatigue")), title: t("squad.fatigue"), help: helpFor("fatigue", t("squad.fatigue")) })}
            {showLoad && th("load", t("squad.short.load"), { numeric: false, visibility: optionalOnPc("load", mobileColumns.includes("load")), title: `${t("squad.load")}: ${t("squad.loadTitle")}`, help: helpFor("load", t("squad.load")) })}
            {th(
              "routeMatch",
              matchLabel ? (
                <span className="inline-flex flex-col items-end leading-tight">
                  <span>{t("squad.short.routeMatch")}</span>
                  <span className="font-normal" data-testid="planning-match-label">{matchLabel}</span>
                </span>
              ) : (
                t("squad.short.routeMatch")
              ),
              { visibility: onMobile("routeMatch"), title: matchLabel ? `${t("squad.routeMatch")}: ${matchLabel}` : t("squad.routeMatch"), help: helpFor("routeMatch", t("squad.routeMatch")) },
            )}
          </tr>
        </thead>
        <tbody>
          {lead && (
            <tr className="border-t border-cz-border" data-testid="planning-sprinter-leads">
              <td colSpan={1 + mobileColumns.filter((key) => key !== "load" || showLoad).length} className="py-2 text-left text-xs text-cz-2">
                <span className="block px-2">{lead}</span>
              </td>
            </tr>
          )}
          {rows.map((row, index) => {
            const checked = picked.has(row.id);
            // En Train now-laast rytter kan hverken tages ind eller ud (serveren afviser begge).
            const disabled = readOnly || row.trainNowLocked || (!checked && !row.selectable);
            const dim = !row.selectable && !checked;
            const detail = details?.get(row.id);
            const load = seasonLoad?.[row.id] ?? null;
            const peak = peakNext?.get(row.id) ?? null;
            const mark = formMarks?.get(row.id);
            const type = typeLabel(row.type);
            return (
              <Fragment key={row.id}>
              <tr
                data-testid="planning-squad-row"
                // 33 px paa pc med 26 px kontroller (TASTE), ens for raekker med og uden rollevaelger (ejer 14/11).
                className={`border-t wide-table:h-[33px] ${squadRows > 0 && index === squadRows ? "border-cz-border-strong" : "border-cz-border"} ${checked ? "bg-cz-subtle" : ""} ${dim ? "text-cz-3" : ""}`}
              >
                <td className={`hidden px-1.5 py-[3px] wide-table:table-cell ${edge("pick")}`}>
                  <label className={`flex items-center justify-center [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-cz-accent disabled:cursor-not-allowed"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => onToggle(row.id)}
                      aria-label={t("squad.pickRider", { name: row.name })}
                    />
                  </label>
                </td>
                <td className="w-full px-1.5 py-1 text-left wide-table:w-auto wide-table:py-[3px]">
                  <div className="flex items-start gap-1 wide-table:block">
                    {/* Mobil: afkrydsningen i navnecellen med en tommelflade paa 44 x 44. */}
                    <label className={`-ms-1.5 flex h-11 w-11 shrink-0 items-center justify-center @max-[22rem]/squad:-me-3 wide-table:hidden ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-cz-accent disabled:cursor-not-allowed"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => onToggle(row.id)}
                        aria-label={t("squad.pickRider", { name: row.name })}
                      />
                    </label>
                    <div className="min-w-0 pt-2.5 wide-table:pt-0">
                      {/* Navnecellens faste raekkefoelge (TASTE P12): nation, navn, derefter status. */}
                      <span className={`inline-flex max-w-full flex-wrap items-center gap-x-1.5 ${compact ? "" : "wide-table:flex-nowrap"}`}>
                        <span className={`inline-flex min-w-0 items-center gap-1.5 ${tight ? "wide-table:basis-full" : ""}`}>
                          {detail?.nationality && <Flag code={detail.nationality} className="shrink-0 text-2xs" />}
                          <RiderNameCell id={row.id} name={row.name} wrap className="text-[13.5px] font-medium text-cz-1 hover:text-cz-accent-t wide-table:whitespace-nowrap" />
                        </span>
                        {load != null && load.raceDays > 0 && (
                          <span
                            className={`shrink-0 whitespace-nowrap font-mono text-3xs tabular-nums text-cz-3 ${compact ? `${tight ? "" : "wide-table:basis-full"} wide-table:leading-none` : ""}`}
                            data-testid="planning-season-load"
                            title={tRaces("racehub.pool.loadTitle", { races: load.races, days: load.raceDays })}
                          >
                            {t("squad.seasonLoad", { days: load.raceDays })}
                          </span>
                        )}
                        {/* Trang tabel paa pc: Type-kolonnen er faldet vaek, saa typen staar under navnet i stedet for at forsvinde. */}
                        {tight && type && (
                          <span className="hidden whitespace-nowrap text-3xs leading-none text-cz-2 wide-table:inline" data-testid="planning-type-under-name">
                            {type}
                          </span>
                        )}
                      </span>
                      {/* Mobil (kompakt): rollen som lille vaelger ved navnet, ellers typen; status og formtop under. */}
                      <div className="mt-1 flex min-w-[min(10rem,calc(100cqw-10.5rem))] flex-wrap items-center gap-x-1.5 gap-y-1 wide-table:hidden">
                        {checked && !readOnly ? (
                          <span className="inline-flex items-center">
                            <RoleSelect row={row} selection={selection} roles={roles} onRole={onRole} className="h-7 min-w-0 py-0 pe-[1.125rem]! ps-1.5! text-2xs" />
                            <RoleHelp role={roleOf(selection, row.id)} terrain={terrain} />
                          </span>
                        ) : checked ? (
                          <span className={`${CHIP} ${NEUTRAL}`}>{t(`role.${roleOf(selection, row.id)}`)}</span>
                        ) : (
                          type && <span className="text-2xs text-cz-3">{type}</span>
                        )}
                        <StatusCell row={row} detail={detail} seasonYear={seasonYear} trainNowLabel={trainNowLabel} mark={mark} picked={checked} inline />
                        {peak && <PeakMark peak={peak} />}
                      </div>
                    </div>
                  </div>
                </td>
                <td className={`${showStatus ? "hidden wide-table:table-cell" : "hidden"} px-1.5 py-[3px] text-left`}>
                  {(shown("status") || reasonRow(row) || mark) && (
                    <div data-testid={lockedRow(row) ? "planning-lock-reason" : undefined}>
                      <StatusCell row={row} detail={detail} seasonYear={seasonYear} trainNowLabel={trainNowLabel} mark={mark} picked={checked} compact={compact} crowded={crowded} reasonOnly={!shown("status")} />
                    </div>
                  )}
                </td>
                <td className={`hidden py-[3px] text-left wide-table:table-cell ${compact ? "ps-0.5! pe-0!" : "px-1.5"}`}>
                  {checked ? (
                    readOnly ? (
                      <span className="text-[13px] text-cz-2">{t(`role.${roleOf(selection, row.id)}`)}</span>
                    ) : (
                      <RoleSelect row={row} selection={selection} roles={roles} onRole={onRole} terrain={terrain} tight={compact} className={roleClass} />
                    )
                  ) : (
                    <span className="text-cz-3">-</span>
                  )}
                  {/* Kolonnen har altid plads til rollevaelgeren, saa det foerste kryds ikke flytter noget (#8419). */}
                  {index === 0 && !readOnly && !checked && (
                    <span aria-hidden="true" className="invisible block h-0 overflow-hidden" data-testid="planning-role-room">
                      <Select size="sm" tabIndex={-1} disabled className={roleClass}>
                        {roles.map((role) => (
                          <option key={role}>{t(`role.${role}`)}</option>
                        ))}
                      </Select>
                    </span>
                  )}
                </td>
                {/* I en smal ramme er der plads til to linjer på 12 px inden for rækkens 33 px. */}
                <td className={`hidden px-1.5 py-[3px] text-left text-[13px] text-cz-2 ${tight ? "" : "wide-table:table-cell"} @max-[48rem]/squad:text-xs @max-[48rem]/squad:leading-none @max-[48rem]/squad:[&>span]:whitespace-normal`}>
                  {type ? (
                    <RiderTypeBadge primaryType={row.type} secondaryType={null} appearance="text" />
                  ) : (
                    <span className="text-cz-3">-</span>
                  )}
                </td>
                <td className={`${onMobile("rating")} whitespace-nowrap text-right ${td}`}>{row.rating ?? <span className="text-cz-3">-</span>}</td>
                <td className={`${onMobile("form")} whitespace-nowrap text-right ${td}`}>
                  {/* Formtoppen staar under formtallet (pc), saa kolonnen ikke bliver bredere. */}
                  <span className="inline-flex flex-col items-end leading-none">
                    <span>{row.form ?? <span className="text-cz-3">-</span>}</span>
                    {peak && <span className="hidden wide-table:inline"><PeakMark peak={peak} /></span>}
                  </span>
                </td>
                <td className={`${optionalOnPc("fatigue", mobileColumns.includes("fatigue"))} whitespace-nowrap text-right ${td}`}>
                  <FatigueCell value={row.fatigue} compact={compact} />
                </td>
                {showLoad && (
                  <td className={`${optionalOnPc("load", mobileColumns.includes("load"))} px-1.5 py-[3px] text-left`}>
                    <LoadCell value={row.load} />
                  </td>
                )}
                <td className={`${onMobile("routeMatch")} whitespace-nowrap text-right ${td} ${edge("routeMatch")}`}>
                  <RouteMatchPlate value={row.routeMatch} />
                </td>
              </tr>
              {squadActions && index === squadRows - 1 && (
                <tr className="border-t border-cz-border" data-testid="planning-squad-actions">
                  {/* Bredde 0 med mindst 100 %: linjens tekst maa ikke flytte tabellens kolonner. */}
                  <td colSpan={visibleColumns} className="!p-0 text-left">
                    <div className="flex w-0 min-w-full flex-wrap items-center gap-x-3 gap-y-1 px-1 py-1.5">{squadActions}</div>
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}

/**
 * Hvad rollen goer i loebets terraen (samme tekster som den gamle sides rollekort). Delt kaptajn og luksushjaelper har
 * intet rollekort; de faar den korte forklaring fra Taktik paa loebssiden. Null uden et tydeligt terraen (ejer 23/12).
 */
function roleHintKey(role: RoleKey, terrain: string): string {
  return roleHint(role, terrain)?.descKey ?? `racePage.tactics.roleWhy.${role}`;
}

function useRoleHint(role: RoleKey, terrain: string | null): string | null {
  const { t } = useTranslation("races");
  if (!terrain) return null;
  return t(roleHintKey(role, terrain));
}

/** Telefonen har ingen hover: samme ?-ikon som ved kolonnerne, ved rytterens rolle. Boblen åbner under vælgeren, så navn og rolle kan ses. */
function RoleHelp({ role, terrain }: { role: RoleKey; terrain: string | null }) {
  const { t } = useTranslation("planning");
  const hint = useRoleHint(role, terrain);
  if (!hint) return null;
  return (
    <Tooltip label={hint} side="bottom">
      <button
        type="button"
        aria-label={t("squad.helpAria", { column: t(`role.${role}`) })}
        className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center text-cz-3 after:absolute after:inset-x-0 after:-inset-y-2"
        data-testid="planning-role-help"
      >
        <HelpGlyph />
      </button>
    </Tooltip>
  );
}

function RoleSelect({
  row,
  selection,
  roles,
  onRole,
  terrain = null,
  tight = false,
  className = "min-w-[8rem]",
}: {
  row: SquadRow;
  selection: Selection;
  roles: RoleKey[];
  onRole: (riderId: string, role: RoleKey) => void;
  /** Kun computeren: boblen ved hover og tastaturfokus. */
  terrain?: string | null;
  /** I en smal ramme staar pilen taettere paa kanten, saa det laengste rollenavn kan ses helt. */
  tight?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("planning");
  const role = roleOf(selection, row.id);
  const hint = useRoleHint(role, terrain);
  return (
    <Tooltip label={hint ?? ""} disabled={!hint} anchorClassName={`block ${tight ? "[&_svg]:right-1.5!" : ""}`}>
      <Select
        size="sm"
        value={role}
        onChange={(e: { target: { value: string } }) => onRole(row.id, e.target.value as RoleKey)}
        aria-label={t("squad.roleFor", { name: row.name })}
        className={className}
      >
        {roles.map((r) => (
          <option key={r} value={r}>
            {t(`role.${r}`)}
          </option>
        ))}
      </Select>
    </Tooltip>
  );
}
