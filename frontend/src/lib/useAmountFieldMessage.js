// #9409 (ejer 16/12): en besked om et ugyldigt beløb må kun stå ét sted.
//
// AmountInput viser selv beskeden under feltet ("Beløbet er for stort ...",
// "Angiv et helt tal"), men melder værdien som tom/0 til forælderen. Forælderens
// egen regel ("Angiv et tilbud over 0 CZ$", "Prisen skal være ...") slog derfor
// også til, og spilleren fik to beskeder, der sagde hver sit.
//
// Hooket husker, om feltets TEKST er ugyldig. Så kan forælderen udelade sin egen
// besked og lade knappen pege på feltets (se blockedByField i useBlockedAction).
//
//   const field = useAmountFieldMessage();
//   <AmountInput feedbackId={field.feedbackId}
//     onValueChange={(v, meta) => { setAmount(v ?? 0); field.track(meta); }}
//     onTextDiscarded={field.reset} />
import { useCallback, useId, useState } from "react";

export function useAmountFieldMessage() {
  const feedbackId = useId();
  const [invalid, setInvalid] = useState(false);
  /** Feltets melding ved hver indtastning. */
  const track = useCallback((/** @type {{ isValid: boolean } | undefined} */ meta) => {
    setInvalid(Boolean(meta) && !meta?.isValid);
  }, []);
  /** Feltet er væk (og dets tekst med): intet er ugyldigt længere. */
  const reset = useCallback(() => setInvalid(false), []);
  return { feedbackId, invalid, track, reset };
}

export default useAmountFieldMessage;
