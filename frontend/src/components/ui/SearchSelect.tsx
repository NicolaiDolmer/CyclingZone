// #9447 · Søgbar liste på React Aria ComboBox. I hvile ser den ud som et ord med
// en lille pil i tabellens titellinje (TASTE P21); trykker man på ordet, kan man
// skrive i det, og listen under viser det, der passer. React Aria giver
// combobox-rollerne, piletaster, Enter, Escape og oplæsning af antal fund.
//
// Værdierne er de samme som i det native <select>, den afløser: "" er første
// valg ("alle"), og ellers optionens egen værdi.

import { useContext, useMemo } from "react";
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
import { menuItemClass, menuListClass } from "./overlay/overlayStyles.ts";
import { matchesSearch } from "./searchSelectFilter.ts";

export type SearchSelectOption = { value: string; label: string };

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
};

// React Aria kan ikke bruge en tom streng som nøgle.
const ALL_KEY = "__all__";
const toKey = (value: string) => (value === "" ? ALL_KEY : value);

// Feltet ligger usynligt oven på ordet og pilen, indtil det har fokus, så de to er
// én trykflade (som det native <select>). Skriften er mindst
// 16 px på berøringsskærme, så iPhone ikke zoomer ind. Fokusringen står inden for
// feltet, ellers klipper titellinjen den.
const INPUT =
  "absolute inset-0 h-full w-full min-w-0 rounded-cz bg-cz-card ps-1.5 font-medium text-cz-1 " +
  "text-[13.5px] pointer-coarse:text-base opacity-0 focus:opacity-100 focus-visible:-outline-offset-2";

function SearchInput({ selectedLabel }: { selectedLabel: string }) {
  const state = useContext(ComboBoxStateContext);
  // Står det valgte navn i feltet, markeres det, så man bare kan skrive videre.
  const selectCurrent = (input: HTMLInputElement) => {
    if (input.value === selectedLabel) input.setSelectionRange(0, input.value.length);
  };
  return (
    <Input
      className={INPUT}
      onFocus={(event) => {
        const input = event.currentTarget;
        requestAnimationFrame(() => selectCurrent(input));
      }}
      onClick={(event) => {
        selectCurrent(event.currentTarget);
        if (!state?.isOpen) state?.open(null, "manual");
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
}: SearchSelectProps) {
  const items = useMemo(() => options.map((option) => ({ ...option, id: toKey(option.value) })), [options]);
  const selectedLabel = (options.find((option) => option.value === value) ?? options[0])?.label ?? "";

  return (
    // React Arias egne oplæsninger og søgningen følger spillets sprog, ikke browserens.
    <I18nProvider locale={locale}>
      <ComboBox
        aria-label={ariaLabel}
        data-testid={testId}
        className="group/search inline-flex min-w-0 items-center"
        defaultItems={items}
        defaultFilter={(text, query) => matchesSearch(text, query, locale)}
        value={toKey(value)}
        onChange={(key) => {
          if (key != null) onChange(key === ALL_KEY ? "" : String(key));
        }}
        allowsEmptyCollection
      >
        <span className="relative inline-flex h-11 min-w-11 items-center gap-1 px-1.5 sm:h-9 pointer-coarse:h-11 group-focus-within/search:min-w-36">
          <span
            aria-hidden="true"
            title={selectedLabel}
            className="min-w-0 truncate text-[13.5px] font-medium text-cz-1 group-focus-within/search:invisible"
          >
            {selectedLabel}
          </span>
          <ChevronDownIcon size={12} aria-hidden="true" className="flex-none text-cz-3 group-focus-within/search:invisible" />
          <SearchInput selectedLabel={selectedLabel} />
        </span>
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
