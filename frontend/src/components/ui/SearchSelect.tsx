// #9447 · Søgbar liste på React Aria ComboBox. To udseender, samme adfærd:
//  - "word": et ord med en lille pil i tabellens titellinje (TASTE P21);
//  - "field": et felt, der i hvile ser ud som kittets Select (filterark og panel).
// Trykker man på den, kan man skrive, og listen under viser det, der passer. React Aria giver
// combobox-rollerne, piletaster, Enter, Escape og oplæsning af antal fund.
//
// Værdierne er de samme som i det native <select>, den afløser: "" er første
// valg ("alle"), og ellers optionens egen værdi.

import { useContext, useEffect, useMemo, useRef } from "react";
import {
  ComboBox,
  ComboBoxStateContext,
  I18nProvider,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
} from "react-aria-components";
import { CheckIcon, ChevronDownIcon } from "./icons/index.jsx";
import { controlClass } from "./fieldStyles.js";
import { menuItemClass, menuListClass } from "./overlay/overlayStyles.ts";
import { matchesSearch, matchesSearchTerm, singleMatch } from "./searchSelectFilter.ts";

export type SearchSelectOption = {
  value: string;
  label: string;
  /** Andre navne, der også findes ved søgning, skrevet uden specialtegn. Vises ikke. */
  searchTerms?: string[];
};

type SearchSelectProps = {
  value: string;
  /** Første option er "alle"-valget med værdien "". */
  options: SearchSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** Vises i listen, når intet passer til det skrevne. */
  emptyLabel: string;
  locale: string;
  testId?: string;
  variant?: "word" | "field";
};

// React Aria kan ikke bruge en tom streng som nøgle.
const ALL_KEY = "__all__";
const toKey = (value: string) => (value === "" ? ALL_KEY : value);

// Feltet ligger usynligt oven på ordet og pilen, indtil det har fokus, så de to er
// én trykflade (som det native <select>). Skriften er mindst
// 16 px på berøringsskærme, så iPhone ikke zoomer ind. Fokusringen står inden for
// feltet, ellers klipper titellinjen den.
const WORD_INPUT =
  "absolute inset-0 h-full w-full min-w-0 rounded-cz bg-cz-card ps-1.5 font-medium text-cz-1 " +
  "text-[13.5px] pointer-coarse:text-base opacity-0 focus:opacity-100 focus-visible:-outline-offset-2";

function SearchInput({ selectedLabel, className, locale }: { selectedLabel: string; className: string; locale: string }) {
  const state = useContext(ComboBoxStateContext);
  const suggested = useRef<string | number | null>(null);
  // Fundet er fremhævet af feltet selv, ikke af spilleren med pilene.
  const automatic = useRef(false);
  // Spilleren er på vej væk fra feltet (tryk udenfor eller Tab), og så vælges der ikke.
  const leaving = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      leaving.current = event.target !== inputRef.current;
    };
    // Fingeren rullede bare, eller der skrives igen: feltet er stadig i brug.
    // Ikke ved focus: React Aria sender et kunstigt focus, når fremhævningen fjernes.
    const stay = () => {
      leaving.current = false;
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointercancel", stay, true);
    document.addEventListener("input", stay, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointercancel", stay, true);
      document.removeEventListener("input", stay, true);
    };
  }, []);
  // React Aria vælger kun med Enter, når noget i listen er fremhævet; ellers springer feltet
  // tilbage til det gamle valg. Er der ét oplagt fund, fremhæves det derfor med det samme.
  // Uden afhængigheder: React Aria fjerner fremhævningen i samme omgang, som teksten ændres.
  useEffect(() => {
    suggested.current = null;
    // Heller ikke på vej væk: i browseren tegnes feltet om, før React Aria selv ser Tab.
    if (leaving.current || !state?.isOpen || state.inputValue === selectedLabel) return;
    const found = [...state.collection];
    const match = found[singleMatch(found.map((item) => item.textValue), state.inputValue, locale)];
    if (!match) return;
    const { focusedKey } = state.selectionManager;
    // Har spilleren selv valgt en anden med pilene, gælder den kun med Enter.
    if (focusedKey != null && focusedKey !== match.key) return;
    suggested.current = match.key;
    if (focusedKey == null) {
      automatic.current = true;
      state.selectionManager.setFocusedKey(match.key);
    }
  });
  // Står det valgte navn i feltet, markeres det, så man bare kan skrive videre.
  const selectCurrent = (input: HTMLInputElement) => {
    if (input.value === selectedLabel) input.setSelectionRange(0, input.value.length);
  };
  return (
    <Input
      ref={inputRef}
      className={className}
      onKeyDownCapture={(event) => {
        leaving.current = event.key === "Tab";
        // React Aria vælger det fremhævede ved Tab. Det gælder kun det, spilleren selv er gået til.
        if (event.key === "Tab" && automatic.current) state?.selectionManager.setFocusedKey(null);
        if (/^(Arrow|Page|Home|End)/.test(event.key)) automatic.current = false;
      }}
      onFocus={(event) => {
        const input = event.currentTarget;
        requestAnimationFrame(() => selectCurrent(input));
      }}
      onClick={(event) => {
        selectCurrent(event.currentTarget);
        if (!state?.isOpen) state?.open(null, "manual");
      }}
      // "Udført" på telefonens tastatur fjerner kun fokus, uden tryk, Tab eller et nyt felt.
      // Det fremhævede fund vælges også dér, men ikke, når man forlader feltet på andre måder.
      // React Aria sender også et kunstigt blur, når et fund fremhæves; da er feltet stadig aktivt.
      // Ved et rigtigt blur har den allerede fjernet fremhævningen, så fundet huskes i `suggested`.
      onBlur={(event) => {
        if (event.currentTarget === document.activeElement) return;
        if (leaving.current || event.relatedTarget) return;
        const key = suggested.current;
        if (key != null && state?.isOpen) state.selectionManager.select(key);
      }}
    />
  );
}

export default function SearchSelect({
  value,
  options,
  onChange,
  ariaLabel,
  emptyLabel,
  locale,
  testId,
  variant = "word",
}: SearchSelectProps) {
  const items = useMemo(() => options.map((option) => ({ ...option, id: toKey(option.value) })), [options]);
  const termsByLabel = useMemo(() => new Map(options.map((option) => [option.label, option.searchTerms ?? []])), [options]);
  const selectedLabel = (options.find((option) => option.value === value) ?? options[0])?.label ?? "";

  return (
    // React Arias egne oplæsninger og søgningen følger spillets sprog, ikke browserens.
    <I18nProvider locale={locale}>
      <ComboBox
        aria-label={ariaLabel}
        data-testid={testId}
        className={variant === "field" ? "group/search relative block" : "group/search inline-flex min-w-0 items-center"}
        defaultItems={items}
        defaultFilter={(text, query) =>
          matchesSearch(text, query, locale) || (termsByLabel.get(text) ?? []).some((term) => matchesSearchTerm(term, query, locale))
        }
        value={toKey(value)}
        onChange={(key) => {
          if (key != null) onChange(key === ALL_KEY ? "" : String(key));
        }}
        allowsEmptyCollection
      >
        {variant === "field" ? (
          <>
            <SearchInput locale={locale} selectedLabel={selectedLabel} className={`${controlClass()} text-ellipsis pr-9`} />
            <ChevronDownIcon
              size={16}
              aria-hidden="true"
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-cz-3"
            />
          </>
        ) : (
          // Bredden er den samme i hvile og med fokus, så valget ved siden af hverken
          // flytter sig eller bliver skjult, mens man skriver. Første valg ("Alle lande")
          // ligger usynligt under ordet, så der også er plads til at skrive, når det
          // valgte land har et kort navn. Feltet krymper stadig med titellinjen.
          <span className="relative inline-flex h-11 min-w-0 items-center gap-1 px-1.5 sm:h-9 pointer-coarse:h-11">
            <span
              aria-hidden="true"
              title={selectedLabel}
              className="grid min-w-0 text-[13.5px] font-medium text-cz-1 group-focus-within/search:invisible"
            >
              <span className="invisible col-start-1 row-start-1 truncate">{options[0]?.label}</span>
              <span className="col-start-1 row-start-1 truncate">{selectedLabel}</span>
            </span>
            <ChevronDownIcon size={12} aria-hidden="true" className="flex-none text-cz-3 group-focus-within/search:invisible" />
            <SearchInput locale={locale} selectedLabel={selectedLabel} className={WORD_INPUT} />
          </span>
        )}
        <Popover
          placement="bottom start"
          offset={4}
          maxHeight={320}
          // Uden menuernes skalerende indgang (cz-menu-panel): React Aria måler det valgtes
          // plads under indgangen, ruller så hele siden på iPhone, og rulningen lukker listen.
          className="flex w-64 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-cz border border-cz-border bg-cz-card text-cz-1 shadow-overlay"
        >
          <ListBox
            className={`${menuListClass()} min-h-0 overflow-y-auto overscroll-contain`}
            renderEmptyState={() => <div className="px-3 py-2 text-sm text-cz-2">{emptyLabel}</div>}
          >
            {(item: SearchSelectOption & { id: string }) => (
              <ListBoxItem id={item.id} textValue={item.label} className={menuItemClass()}>
                {({ isSelected }) => (
                  <>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {isSelected && <CheckIcon size={16} aria-hidden="true" />}
                  </>
                )}
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </ComboBox>
    </I18nProvider>
  );
}
