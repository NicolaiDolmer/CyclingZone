// #6915 · Én tastaturgenvej vist som taster: `Mod+K` bliver ⌘ K på Mac og
// Ctrl K ellers, en sekvens som `G D` bliver to taster med "then"-ord imellem
// for skærmlæsere. Platformen kommer fra HotkeysProvider eller registreres.
// dir="ltr" så tasterne aldrig vendes om på en højre-til-venstre-side.

import { useTranslation } from "react-i18next";
import { useFormatForDisplay } from "../../../lib/hotkeys/index.ts";
import { kbdClass } from "./overlayStyles.ts";

type Chord = string;
export type KbdHotkey = Chord | readonly Chord[] | { default: Chord | readonly Chord[]; alternates?: readonly (Chord | readonly Chord[])[] };

/** Den primære tast for platformen (en sekvens beholdes som sekvens). */
function primary(hotkey: KbdHotkey): Chord | readonly Chord[] {
  if (typeof hotkey === "string" || Array.isArray(hotkey)) return hotkey as Chord | readonly Chord[];
  return (hotkey as { default: Chord | readonly Chord[] }).default;
}

export default function Kbd({ hotkey, className = "" }: { hotkey: KbdHotkey; className?: string }) {
  const { t } = useTranslation("common");
  const format = useFormatForDisplay();
  const main = primary(hotkey);
  const steps: Chord[] = typeof main === "string" ? [main] : [...main];
  // Én liste af taster pr. trin; et trin som Mod+K giver flere taster.
  const parts = steps.map((step) => format(step as never, { parts: true }) as unknown as string[]);
  return (
    <span dir="ltr" className={`inline-flex items-center gap-1 ${className}`.trim()}>
      {parts.map((keys, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-2xs text-cz-3">{t("shortcuts.then")}</span>}
          <kbd className="inline-flex items-center gap-0.5">
            {keys.map((key, j) => (
              <kbd key={j} className={kbdClass()}>{key}</kbd>
            ))}
          </kbd>
        </span>
      ))}
    </span>
  );
}
