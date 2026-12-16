// #2718/#2719/#2254 — modgiften mod "døde klik".
//
// Et kontrol-element der ikke kan køre lige nu er i én af to tilstande, og de
// SKAL behandles forskelligt:
//
//   • I gang (in-flight) → ægte `disabled` + spinner/label. Selv-forklarende:
//     spilleren kan se at noget sker, så han venter i stedet for at klikke igen.
//
//   • Blokeret (validering, manglende data, for lav saldo, ...) → ALDRIG bare
//     `disabled`. En disabled knap er usynlig for spilleren: han ser en knap der
//     ligner en knap, trykker, og der sker ingenting. Så trykker han igen. Og
//     igen. (#2718: 15 gange i træk, efterfulgt af et rage-click.)
//
// Blokerede kontroller får derfor `aria-disabled` i stedet for `disabled` — så
// klikket faktisk rammer et element vi kan svare på — en synlig begrundelse
// bundet via `aria-describedby`, og en kort puls-kvittering på klikket så
// handlingen aldrig føles ubesvaret.
//
// Regel: `reason` er en FÆRDIG, lokaliseret sætning der forklarer hvorfor, i
// spillerens eget sprog. Er den falsy, er kontrollen ikke blokeret.
import { useCallback, useId, useState } from "react";

export function useBlockedAction(reason) {
  const reasonId = useId();
  // Ændres ved hvert blokeret klik. BlockedNote bruger den som React-key, så
  // noten gen-monteres og CSS-pulsen starter forfra — det er selve kvitteringen.
  const [pulseKey, setPulseKey] = useState(0);
  const blocked = Boolean(reason);

  // Spredes på selve kontrollen. Bemærk: IKKE `disabled` — se filhovedet.
  const blockedProps = blocked
    ? { "aria-disabled": true, "aria-describedby": reasonId }
    : {};

  // Pak den rigtige handler: blokeret → kør den ikke, men kvittér synligt.
  const guard = useCallback(
    (run) => (event) => {
      if (!blocked) return run?.(event);
      event?.preventDefault?.();
      setPulseKey((n) => n + 1);
      return undefined;
    },
    [blocked],
  );

  return { blocked, reason, reasonId, pulseKey, blockedProps, guard };
}

/**
 * #9409 (ejer 16/12): når årsagen er, at teksten i et beløbsfelt er ugyldig,
 * viser feltet allerede beskeden under sig. Så udelades noten ved knappen
 * (ellers står der to beskeder), men knappen er stadig spærret, og dens
 * beskrivelse peger på feltets besked. `fieldMessageId` skal være id'et på en
 * besked, der faktisk vises (AmountInput feedbackId, mens teksten er ugyldig);
 * er den falsy, returneres `block` uændret.
 * @template {{ blocked: boolean, reason: unknown, blockedProps: object, guard: Function }} B
 * @param {B} block @param {string | null | false | undefined} fieldMessageId
 */
export function blockedByField(block, fieldMessageId) {
  if (!fieldMessageId) return block;
  return {
    ...block,
    blocked: true,
    reason: null,
    blockedProps: { "aria-disabled": true, "aria-describedby": fieldMessageId },
    // Egen guard: den oprindelige spaerrer kun, naar der ER en grund i forvejen.
    // Uden den ville knappen se spaerret ud, mens klikket gik igennem.
    guard: () => (/** @type {{ preventDefault?: () => void } | undefined} */ event) => {
      event?.preventDefault?.();
      return undefined;
    },
  };
}

export default useBlockedAction;
