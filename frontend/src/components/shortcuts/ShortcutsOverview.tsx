// #6915 · `?`-oversigten: alle genveje i grupper, med taster for spillerens
// platform, og kontakten for genveje på én tast (WCAG 2.1.4). Listen bygges af
// den centrale liste (lib/hotkeys/catalog.ts), så oversigten aldrig kan vise en
// genvej, der ikke findes. Vinduet er kittets Dialog på React Aria; mens det er
// åbent, ejer det tastaturet (eget område, exclusive), så `G` + bogstav ikke
// fyrer bag det.

import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "../ui/overlay/Dialog.tsx";
import Kbd from "../ui/overlay/Kbd.tsx";
import Toggle from "../ui/Toggle.jsx";
import { appHotkeys, groupedShortcuts, HotkeysProvider } from "../../lib/hotkeys/index.ts";

export interface ShortcutsOverviewProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  singleKeysOn: boolean;
  onSingleKeysChange: (on: boolean) => void;
}

export default function ShortcutsOverview({ isOpen, onOpenChange, singleKeysOn, onSingleKeysChange }: ShortcutsOverviewProps) {
  const { t } = useTranslation("common");
  const scope = `shortcuts-overview-${useId()}`;
  const toggleId = `${scope}-single-keys`;
  return (
    <HotkeysProvider scope={scope} exclusive enabled={isOpen}>
      <Dialog
        isOpen={isOpen}
        onOpenChange={onOpenChange}
        title={t("shortcuts.title")}
        description={t("shortcuts.description")}
        size="md"
      >
        <div className="flex flex-col gap-5" data-testid="shortcuts-overview">
          {groupedShortcuts().map(({ group, ids }) => (
            <section key={group} aria-labelledby={`${scope}-${group}`}>
              <h3 id={`${scope}-${group}`} className="mb-1 text-sm font-semibold text-cz-2">
                {t(`shortcuts.groups.${group}`)}
              </h3>
              <dl className="divide-y divide-cz-border">
                {ids.map((id) => {
                  const hotkey = appHotkeys[id].hotkey;
                  return (
                    <div key={id} className="flex items-center justify-between gap-4 py-2">
                      <dt className="min-w-0 text-sm text-cz-1">{t(String(appHotkeys[id].meta?.name))}</dt>
                      <dd className="shrink-0">{hotkey && <Kbd hotkey={hotkey as never} />}</dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          ))}
          <div className="border-t border-cz-border pt-4">
            <Toggle
              id={toggleId}
              checked={singleKeysOn}
              onChange={(e: { target: { checked: boolean } }) => onSingleKeysChange(e.target.checked)}
              label={t("shortcuts.singleKeys.label")}
            />
            <p className="mt-1.5 text-xs text-cz-2">{t("shortcuts.singleKeys.hint")}</p>
          </div>
        </div>
      </Dialog>
    </HotkeysProvider>
  );
}
