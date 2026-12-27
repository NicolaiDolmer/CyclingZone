import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { logEvent } from "../../lib/logEvent.js";
import { useModalA11y } from "../../hooks/useModalA11y.js";
import Portal from "./Portal.jsx";
import Input from "./Input.jsx";
import { WRAP } from "./dataTableStyles.js";
import { backdropClass } from "./modalStyles.js";
import { BookOpenIcon, CheckIcon, ChevronDownIcon, FilterIcon, SearchIcon, TableIcon, XIcon } from "./icons/index.jsx";
import { SENTENCE_CASE } from "./sentenceCase.ts";
import {
  choiceLabel,
  columnsSummary,
  tableControlPayload,
  type TitleBarChoice,
  type TitleBarColumnItem,
  type TitleBarColumns,
  type TitleBarView,
} from "./tableTitleBar.ts";

// #8280 (TASTE P21, ejer 19/11) — tabellens titellinje. ÉN linje (min. 44 px)
// inde i tabellens ramme, i stedet for kasse-selects, chip-række og løsrevne
// rækker over tabellen:
//
//   Division 2 ▾ · All ▾ · Standings ▾            ▽  ▦ 3/9  ⌕
//
//  - `choices`: valgene som ORD med en lille pil. Hvert ord er sit eget native
//    <select> (usynligt, lagt over ordet), så valget åbner på tryk og virker med
//    skærmlæser og på Android uden en hjemmelavet menu.
//  - `filters`: alt andet bag ét filter-ikon (ark), med tæller når noget er sat.
//  - `columns`: kolonne-knap (tabel-ikon + "N/M") der åbner et ark.
//  - `search`: yderst til højre; ikon på telefon (folder et felt ud), felt på
//    computer.
//  - `trailing`: stille tabel-handlinger (fx Sammenlign) på computeren.
//  - `chips` (#9011, MOBILE_TASTE): telefonens chip-række under linjen:
//    "Filtre N" først (åbner filter-arket), så sidens egne chips (aktive filtre
//    med ×, til/fra-chips som Mine bud), og "Gemte filtre" sidst. Rækken ruller
//    vandret. Med chips står filter-ikonet ikke i linjen på telefon.
//  - `saved` (#9011): "Gemte filtre" som eget ark. Telefon: sidste chip.
//    Computer: knap i linjen.
//  - `choices[].only`: "phone" | "desktop" — et valg der kun findes på den ene
//    skærmstørrelse (fx listevalget "Alle opslag ▾" på telefon).
//  - `view` (#9329, ejer 17/12): telefonens skifter mellem tabellens visninger (Overblik |
//    Evner), kantet og til venstre i linjen. Computeren beholder sit valg i `choices`.
//    I den færdige tabel har kolonneknappen på telefon sit navn og står yderst til højre.
// Ingen guld: en kontrol over en tabel er ikke sidens primære handling (TASTE P3).
// Ingen skygge, ingen pille-radius, hairlines.
//
// `framed` giver linjen sin egen ramme (til loading/tom-tilstand uden for en
// DataTable), så kontrollerne aldrig forsvinder sammen med rækkerne.
const CHIP =
  "inline-flex min-h-11 flex-none items-center gap-1.5 rounded-cz border px-3 " +
  `font-data text-2xs font-semibold uppercase tracking-[.06em] ${SENTENCE_CASE} transition-colors duration-150`;

export type TitleBarChip = {
  key: string;
  label: ReactNode;
  icon?: ReactNode;
  /** Til/fra-chip (aria-pressed). Udeladt = almindelig chip. */
  pressed?: boolean;
  onClick?: () => void;
  /** Aktivt filter: chippen viser × og fjerner filtret. */
  onRemove?: () => void;
  removeLabel?: string;
  testId?: string;
};

const ICON_BTN =
  "relative inline-flex h-11 min-w-11 flex-none items-center justify-center gap-1.5 rounded-cz px-2 " +
  "text-cz-2 transition-colors duration-150 hover:text-cz-1 sm:h-9 sm:min-w-9";

type TableTitleBarProps = {
  page?: string;
  choices?: TitleBarChoice[];
  /** Kun telefon: tabellens visninger side om side. */
  view?: TitleBarView | null;
  compactChoices?: boolean;
  filters?: {
    label?: string;
    count?: number;
    onReset?: () => void;
    /** Overstyrer standard-nulstilleren i arkets fod (fx sidens egen knap med tæller). */
    footer?: ReactNode;
    children?: ReactNode;
  } | null;
  columns?: TitleBarColumns | null;
  search?: {
    value: string;
    onChange: (event: ChangeEvent<HTMLInputElement>) => void;
    placeholder?: string;
    ariaLabel?: string;
    testId?: string;
    /** Feltet er 240 px, når der er plads, og aldrig under 192 (#9329: ranglisterne som i dag). */
    wide?: boolean;
  } | null;
  trailing?: ReactNode;
  chips?: TitleBarChip[] | null;
  saved?: { label?: string; children?: ReactNode } | null;
  /** #9329: aktive filtre som chips med × i en egen linje på alle bredder; vises kun, når der er nogen. */
  filterChips?: TitleBarChip[] | null;
  framed?: boolean;
  tour?: string;
  className?: string;
};

// Kolonnearkets linjer (fladt eller pr. gruppe). Låste kolonner er synlige og kan ikke slås fra.
function ColumnItems({
  items,
  onToggle,
  track,
}: {
  items: TitleBarColumnItem[];
  onToggle: (key: string) => void;
  track: (control: string, item?: string | null) => void;
}) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => (
        <li key={item.key}>
          <button
            type="button"
            aria-pressed={item.checked}
            disabled={item.disabled}
            onClick={() => {
              track("column", item.key);
              onToggle(item.key);
            }}
            className={`flex min-h-11 w-full items-center justify-between gap-3 border-b border-cz-border px-1 text-left text-sm transition-colors ${
              item.checked ? "text-cz-1" : "text-cz-2 hover:text-cz-1"
            } ${item.disabled ? "opacity-40" : ""}`}
          >
            <span className="min-w-0 wrap-normal">{item.label}</span>
            <span className="flex h-4 w-4 flex-none items-center justify-center">
              {item.checked && <CheckIcon size={16} aria-hidden="true" />}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function TableTitleBar({
  page,
  choices = [],
  view: ownView = null,
  compactChoices = false,
  filters = null,
  columns = null,
  search = null,
  trailing = null,
  chips = null,
  saved = null,
  filterChips = null,
  framed = false,
  tour = undefined,
  className = "",
}: TableTitleBarProps) {
  const { t } = useTranslation("common");
  const [sheet, setSheet] = useState<"filters" | "columns" | "saved" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const loggedRef = useRef<Set<string>>(new Set());

  // Én hændelse pr. kontrol pr. besøg på siden: formålet er at se HVILKE
  // kontroller der bruges (så standardvalg kan afgøres ud fra brug), ikke at
  // tælle hvert tryk. Kun side + kontrolnavn sendes, aldrig værdier.
  function track(control: string, item: string | null = null) {
    const id = `${control}:${item ?? ""}`;
    if (loggedRef.current.has(id)) return;
    loggedRef.current.add(id);
    logEvent("table_control_used", tableControlPayload(page, control, item));
  }

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  const hasSearchValue = Boolean(search?.value);
  const filterCount = filters?.count ?? 0;

  // Den færdige tabel (#9329) har sin egen kolonnevælger; de andre tabeller er uændrede.
  const standard = Boolean(columns?.panel);
  // Tabellen selv ved, hvornår den er i telefonens form; ellers sidens egen `view`.
  const view = columns?.view ?? ownView;
  const phoneSearch = search && (
    <button
      type="button"
      className={`${ICON_BTN} sm:hidden ${hasSearchValue ? "text-cz-1" : ""}`}
      aria-label={search.ariaLabel ?? search.placeholder}
      data-testid={search.testId ? `${search.testId}-open` : undefined}
      onClick={() => setSearchOpen(true)}
    >
      <SearchIcon size={16} aria-hidden="true" />
      {hasSearchValue && <span aria-hidden="true" className="absolute right-1.5 top-2.5 h-1.5 w-1.5 rounded-full bg-cz-1" />}
    </button>
  );

  // #9329 (ejer 20/12): står land og rolle også på telefonen ved siden af skifteren, får de
  // deres egen linje under den, så ordene kan læses (som i den gamle tabel).
  const choiceRow = Boolean(view) && !(search && searchOpen) && choices.some((c) => c.only !== "desktop");

  const bar = (
    <div
      data-testid="table-title-bar"
      data-tour={tour}
      className={`flex min-h-11 items-center border-b border-cz-border ${compactChoices ? "gap-x-0 px-1 sm:gap-x-1" : "gap-x-1 px-3"} sm:px-4 ${standard ? "max-sm:px-4 max-sm:py-2 sm:py-0.5 " : ""}${view ? "max-sm:gap-x-0 " : ""}${choiceRow ? "max-sm:flex-wrap " : ""}${className}`}
    >
      {/* Telefon: åbent søgefelt overtager hele linjen, så højden aldrig vokser. */}
      {search && searchOpen && (
        <div className="flex w-full items-center gap-2 sm:hidden">
          <div className="relative min-w-0 flex-1">
            <SearchIcon
              size={15}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cz-3"
            />
            <Input
              ref={searchRef}
              data-testid={search.testId ? `${search.testId}-mobile` : undefined}
              type="search"
              size="sm"
              value={search.value}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                track("search");
                search.onChange(e);
              }}
              placeholder={search.placeholder}
              aria-label={search.ariaLabel ?? search.placeholder}
              className="pl-8"
            />
          </div>
          <button
            type="button"
            className={ICON_BTN}
            aria-label={t("table.titleBar.closeSearch")}
            data-testid="table-search-close"
            onClick={() => setSearchOpen(false)}
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className={`flex min-w-0 flex-1 items-center gap-x-1 ${standard ? "sm:flex-wrap sm:gap-y-1 " : ""}${view ? "max-sm:flex-wrap max-sm:gap-x-0 max-sm:gap-y-2 " : ""}${choiceRow ? "max-sm:contents " : ""}${search && searchOpen ? "max-sm:hidden" : ""}`}>
        {view && (
          <div role="group" aria-label={view.label} data-testid="table-view" className={`flex flex-none overflow-hidden rounded-cz border border-cz-border sm:hidden ${choiceRow ? "me-auto" : ""}`}>
            {view.options.map((option) => {
              const active = option.value === view.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={
                    active
                      ? undefined
                      : () => {
                          track(`view:${option.value}`);
                          view.onChange(option.value);
                        }
                  }
                  className={`min-h-11 px-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-current ${
                    active ? "cursor-default bg-cz-1 font-semibold text-cz-card" : "font-medium text-cz-2 transition-colors duration-150 hover:text-cz-1"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
        <div data-testid="table-choices" className={`${compactChoices
          ? `flex min-w-0 flex-1 items-center max-sm:flex-wrap ${standard ? "sm:flex-auto sm:flex-wrap" : "sm:overflow-hidden"}`
          // Den færdige tabel: er der ikke plads, går valgene ned på næste linje i stedet for at skæres af.
          : standard ? "flex min-w-0 flex-1 items-center max-sm:overflow-hidden sm:flex-auto sm:flex-wrap" : "flex min-w-0 flex-1 items-center overflow-hidden"
        }${choiceRow ? " max-sm:order-last max-sm:basis-full max-sm:pt-1" : ""}`}>
          {choices.map((choice, index) => {
            // Prikken foran et valg vises kun når et tidligere valg står på SAMME skærm.
            const earlier = choices.slice(0, index);
            const dotPhone = !compactChoices && earlier.some((c) => c.only !== "desktop");
            const dotDesktop = earlier.some((c) => c.only !== "phone");
            const dotClass = `px-0.5 text-cz-3 ${dotPhone ? "inline" : "hidden"} ${dotDesktop ? "sm:inline" : "sm:hidden"}`;
            const onlyClass = choice.only === "phone" ? "sm:hidden" : choice.only === "desktop" ? "max-sm:hidden" : "";
            return (
            <span key={choice.key} className={`${compactChoices
              ? "flex min-w-0 shrink items-center max-sm:shrink-0 max-sm:basis-[min-content]"
              : "flex min-w-0 shrink items-center"
            } ${onlyClass}`}>
              {index > 0 && (dotPhone || dotDesktop) && (
                <span aria-hidden="true" className={dotClass}>
                  ·
                </span>
              )}
              {choice.Control ? (
                <choice.Control
                  choice={choice}
                  onPick={(value) => {
                    track(`choice:${choice.key}`);
                    choice.onChange({ target: { value } });
                  }}
                />
              ) : (
              <label className={`relative inline-flex h-11 min-w-0 cursor-pointer items-center rounded-cz font-medium text-cz-1 has-[select:focus-visible]:outline-2 has-[select:focus-visible]:outline-offset-[-2px] has-[select:focus-visible]:outline-cz-accent-t sm:h-9 ${
                compactChoices ? "gap-0.5 px-0.5 text-xs max-sm:h-auto max-sm:min-h-11 max-sm:py-1 sm:gap-1 sm:px-1.5 sm:text-[13.5px]" : "gap-1 px-1.5 text-[13.5px]"
              }`}>
                <span className={compactChoices ? "min-w-0 sm:truncate" : "truncate"} title={choiceLabel(choice)}>
                  {choiceLabel(choice)}
                </span>
                <ChevronDownIcon size={12} aria-hidden="true" className={compactChoices ? "size-2.5 flex-none text-cz-3 sm:size-3" : "flex-none text-cz-3"} />
                <select
                  aria-label={choice.ariaLabel}
                  value={choice.value}
                  onChange={(e) => {
                    track(`choice:${choice.key}`);
                    choice.onChange(e);
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0 focus-visible:outline-hidden"
                >
                  {choice.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              )}
            </span>
            );
          })}
        </div>

        {trailing && <div className="hidden flex-none items-center gap-2 sm:flex">{trailing}</div>}

        {saved && (
          <button
            type="button"
            className={`${ICON_BTN} max-sm:hidden`}
            data-testid="table-saved-open"
            aria-haspopup="dialog"
            onClick={() => {
              track("saved_filters");
              setSheet("saved");
            }}
          >
            <BookOpenIcon size={16} aria-hidden="true" />
            <span className="text-xs">{saved.label ?? t("table.titleBar.savedFilters")}</span>
          </button>
        )}

        {filters && (
          <button
            type="button"
            className={`${ICON_BTN} ${filterCount > 0 ? "text-cz-1" : ""} ${chips ? "max-sm:hidden" : ""}`}
            data-testid="table-filters-open"
            aria-haspopup="dialog"
            onClick={() => {
              track("filters");
              setSheet("filters");
            }}
          >
            {/* Navnet er label + det synlige tal (fx "Filtre 2"), ikke et aria-label der
                skjuler tallet: axe label-content-name-mismatch, og talestyring skal kunne
                sige det man ser. */}
            <span className="sr-only">{filters.label ?? t("table.titleBar.filters")}</span>
            <FilterIcon size={16} aria-hidden="true" />
            {filterCount > 0 && <span className="font-data text-2xs font-semibold tabular-nums">{filterCount}</span>}
          </button>
        )}

        {standard && phoneSearch}

        {columns && (
          <button
            type="button"
            className={
              standard
                ? `${ICON_BTN} max-sm:border max-sm:border-cz-border max-sm:px-3 max-sm:text-cz-1`
                : compactChoices ? `${ICON_BTN} max-sm:gap-0.5 max-sm:px-1` : ICON_BTN
            }
            data-testid="table-columns-open"
            aria-haspopup="dialog"
            onClick={() => {
              track("columns");
              setSheet("columns");
            }}
          >
            {!standard && <span className="sr-only">{columns.label ?? t("table.titleBar.columns")}</span>}
            {/* Med skifteren i linjen er der kun plads til ordet på en smal telefon. */}
            <TableIcon size={16} aria-hidden="true" className={view ? "max-sm:hidden" : undefined} />
            {standard && <span className="text-sm font-medium sm:sr-only">{columns.label ?? t("table.titleBar.columns")}</span>}
            <span className={`font-data text-2xs font-semibold tabular-nums ${standard ? "max-sm:hidden" : ""}`.trim()}>
              {columnsSummary(columns.count, columns.total)}
            </span>
          </button>
        )}

        {search && (
          <>
            {!standard && phoneSearch}
            <div className={`relative hidden sm:block ${search.wide ? "w-60 min-w-48 shrink" : "w-48 flex-none"}`}>
              <SearchIcon
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cz-3"
              />
              <Input
                type="search"
                size="sm"
                value={search.value}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  track("search");
                  search.onChange(e);
                }}
                placeholder={search.placeholder}
                aria-label={search.ariaLabel ?? search.placeholder}
                data-testid={search.testId}
                className="pl-8"
              />
            </div>
          </>
        )}
      </div>

      {filters && (
        <TableSheet
          open={sheet === "filters"}
          onClose={() => setSheet(null)}
          title={filters.label ?? t("table.titleBar.filters")}
          closeLabel={t("table.titleBar.close")}
          footer={
            filters.footer ?? (filters.onReset && filterCount > 0 ? (
              <button
                type="button"
                onClick={filters.onReset}
                className="text-xs text-cz-2 transition-colors hover:text-cz-1"
              >
                {t("controls.clearFilters")}
              </button>
            ) : null)
          }
        >
          {filters.children}
        </TableSheet>
      )}

      {columns && (
        <TableSheet
          open={sheet === "columns"}
          onClose={() => setSheet(null)}
          title={columns.label ?? t("table.titleBar.columns")}
          closeLabel={t("table.titleBar.close")}
          doneLabel={columns.panel ? t("table.columns.done") : undefined}
          footer={columns.panelFooter}
        >
          {columns.hint && <p className="mb-2 text-xs text-cz-3">{columns.hint}</p>}
          {columns.panel ? (
            columns.panel
          ) : columns.groups?.length ? (
            columns.groups.map((group) => (
              <section key={group.key} aria-labelledby={`cols-group-${group.key}`} className="mb-3 last:mb-0">
                <div className="flex items-center justify-between gap-3 border-b border-cz-border py-1">
                  <h3 id={`cols-group-${group.key}`} className={`font-data text-2xs font-semibold uppercase tracking-[.06em] text-cz-3 ${SENTENCE_CASE}`}>
                    {group.label}
                  </h3>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      disabled={group.allShown}
                      onClick={() => {
                        track("column-group-show", group.key);
                        group.onShowAll();
                      }}
                      className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-cz-2 hover:text-cz-1 disabled:opacity-40"
                    >
                      {t("table.titleBar.showAll")}
                    </button>
                    <button
                      type="button"
                      disabled={group.allHidden}
                      onClick={() => {
                        track("column-group-hide", group.key);
                        group.onHideAll();
                      }}
                      className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-cz-2 hover:text-cz-1 disabled:opacity-40"
                    >
                      {t("table.titleBar.hideAll")}
                    </button>
                  </span>
                </div>
                <ColumnItems items={group.items} onToggle={columns.onToggle} track={track} />
              </section>
            ))
          ) : (
            <ColumnItems items={columns.items} onToggle={columns.onToggle} track={track} />
          )}
          {columns.footer && (
            <button
              type="button"
              aria-pressed={columns.footer.checked}
              onClick={() => {
                track("column", "full-table");
                columns.footer?.onToggle();
              }}
              className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-cz-1"
            >
              <TableIcon size={16} aria-hidden="true" />
              {columns.footer.label}
              {columns.footer.checked && <CheckIcon size={16} aria-hidden="true" />}
            </button>
          )}
        </TableSheet>
      )}
    </div>
  );

  const chipRow = chips ? (
    <div
      data-testid="table-chip-row"
      className="flex gap-1.5 overflow-x-auto border-b border-cz-border px-3 py-2 sm:hidden"
    >
      {filters && (
        <button
          type="button"
          aria-haspopup="dialog"
          data-testid="table-chip-filters"
          onClick={() => {
            track("filters");
            setSheet("filters");
          }}
          className={`${CHIP} ${filterCount > 0 ? "border-cz-1 text-cz-1" : "border-cz-border text-cz-2"}`}
        >
          <FilterIcon size={13} aria-hidden="true" />
          {filters.label ?? t("table.titleBar.filters")}
          <span className="tabular-nums">{filterCount}</span>
        </button>
      )}
      {chips.map((chip) => {
        if (chip.onRemove) {
          return (
            <button
              key={chip.key}
              type="button"
              data-testid={chip.testId}
              onClick={chip.onRemove}
              aria-label={chip.removeLabel}
              className={`${CHIP} border-cz-1 text-cz-1`}
            >
              {chip.icon}
              <span aria-hidden={chip.removeLabel ? "true" : undefined}>{chip.label}</span>
              <XIcon size={12} aria-hidden="true" />
            </button>
          );
        }
        const pressable = chip.pressed !== undefined;
        return (
          <button
            key={chip.key}
            type="button"
            data-testid={chip.testId}
            aria-pressed={pressable ? chip.pressed : undefined}
            onClick={() => {
              track(`chip:${chip.key}`);
              chip.onClick?.();
            }}
            className={`${CHIP} ${chip.pressed ? "border-cz-1 text-cz-1" : "border-cz-border text-cz-2"}`}
          >
            {chip.icon}
            {chip.label}
          </button>
        );
      })}
      {saved && (
        <button
          type="button"
          aria-haspopup="dialog"
          data-testid="table-chip-saved"
          onClick={() => {
            track("saved_filters");
            setSheet("saved");
          }}
          className={`${CHIP} border-cz-border text-cz-2`}
        >
          <BookOpenIcon size={13} aria-hidden="true" />
          {saved.label ?? t("table.titleBar.savedFilters")}
        </button>
      )}
    </div>
  ) : null;

  const savedSheet = saved ? (
    <TableSheet
      open={sheet === "saved"}
      onClose={() => setSheet(null)}
      title={saved.label ?? t("table.titleBar.savedFilters")}
      closeLabel={t("table.titleBar.close")}
    >
      {saved.children}
    </TableSheet>
  ) : null;

  const filterChipRow = filterChips?.length ? (
    <div
      data-testid="table-active-filters"
      className="flex flex-wrap gap-1.5 border-b border-cz-border px-3 py-1.5 sm:px-4"
    >
      {filterChips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          data-testid={chip.testId}
          onClick={() => {
            track("filter-removed", chip.key);
            chip.onRemove?.();
          }}
          aria-label={chip.removeLabel}
          className="inline-flex min-h-[26px] items-center gap-1.5 rounded-cz border border-cz-border px-2 text-xs text-cz-1 transition-colors hover:border-cz-1 max-sm:min-h-11 pointer-coarse:min-h-11"
        >
          <span aria-hidden={chip.removeLabel ? "true" : undefined}>{chip.label}</span>
          <XIcon size={12} aria-hidden="true" />
        </button>
      ))}
    </div>
  ) : null;

  const content = chipRow || savedSheet || filterChipRow ? (
    <>
      {bar}
      {filterChipRow}
      {chipRow}
      {savedSheet}
    </>
  ) : bar;

  return framed ? <div className={WRAP}>{content}</div> : content;
}

// Ark (TASTE P18): bund-ark på telefon, panel i højre side på computer. Samme
// focus-trap/Escape/scroll-lås som Modal via useModalA11y.
export function TableSheet({
  open,
  onClose,
  title,
  closeLabel,
  doneLabel,
  footer = null,
  paused = false,
  children,
}: {
  open: boolean;
  // #9011: en bekraeftelse aabnet INDE fra arket ejer Escape og Tab, mens den
  // staar aaben; arket bliver staaende bag den med sin tilstand.
  paused?: boolean;
  onClose: () => void;
  title: string;
  closeLabel: string;
  /** Tekstknap i stedet for krydset, når arket er noget, man bliver færdig med (#9329). */
  doneLabel?: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const ref = useModalA11y(open && !paused ? onClose : null, Boolean(open) && !paused);
  if (!open) return null;
  return (
    <Portal>
      <div className="fixed inset-0 z-modal flex items-end justify-center sm:items-stretch sm:justify-end">
        <div className={backdropClass()} aria-hidden="true" onClick={onClose} />
        <div
          ref={ref}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="relative flex max-h-[85dvh] w-full flex-col rounded-t-cz border border-cz-border bg-cz-card pb-[env(safe-area-inset-bottom)] outline-hidden sm:max-h-none sm:w-[360px] sm:rounded-none sm:border-y-0 sm:border-r-0"
        >
          <div className="flex min-h-11 items-center justify-between gap-3 border-b border-cz-border px-4">
            <h2 className="font-display text-xl leading-none tracking-[.01em] text-cz-1">{title}</h2>
            {doneLabel ? (
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 flex-none items-center text-sm font-semibold text-cz-1 underline-offset-4 hover:underline"
              >
                {doneLabel}
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label={closeLabel}
                className="inline-flex h-11 w-11 flex-none items-center justify-center text-cz-3 transition-colors hover:text-cz-1"
              >
                <XIcon size={18} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
          {footer && <div className="flex justify-end border-t border-cz-border px-4 py-3">{footer}</div>}
        </div>
      </div>
    </Portal>
  );
}
