// #7535 · Bjaelken for ugemte aendringer. Vises naar spilleren vil skifte loeb med en ugemt trup:
// "Ugemte aendringer i X: Bliv her / Kassér / Gem og aabn". Intet gaar tabt tavst.
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./primitives.ts";

export default function UnsavedBar({
  raceName,
  nextName,
  busy,
  onStay,
  onDiscard,
  onSaveAndOpen,
}: {
  raceName: string;
  nextName?: string;
  busy: boolean;
  onStay: () => void;
  onDiscard: () => void;
  onSaveAndOpen: () => void;
}) {
  const { t } = useTranslation("planning");
  return (
    <div
      role="alertdialog"
      aria-label={t("unsavedBar.label")}
      data-testid="planning-unsaved-bar"
      className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-cz border border-cz-border bg-cz-card px-4 py-2.5"
    >
      <p className="min-w-0 text-[13px] text-cz-1">
        <span className="font-semibold">{t("unsavedBar.text", { race: raceName })}</span>
        {nextName ? <span className="text-cz-2"> {t("unsavedBar.next", { race: nextName })}</span> : null}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onStay} disabled={busy}>
          {t("unsavedBar.stay")}
        </Button>
        <Button variant="secondary" size="sm" onClick={onDiscard} disabled={busy}>
          {t("unsavedBar.discard")}
        </Button>
        <Button variant="secondary" size="sm" onClick={onSaveAndOpen} loading={busy}>
          {t("unsavedBar.saveAndOpen")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Telefonen (#8419, tegning 4): spoergsmaalet staar nederst, hvor Gem ellers staar, saa det altid ses, og listen
 * bliver, hvor den er. Grunden til, at der ikke kan gemmes, staar over knapperne. Tastaturet gaar til "Bliv her"
 * og tilbage til det, spilleren trykkede paa.
 */
export function UnsavedAskBar({
  raceName,
  nextName,
  busy,
  saving,
  reason,
  error,
  errorHeard = false,
  errorSlot,
  onStay,
  onDiscard,
  onSave,
}: {
  raceName: string;
  /** Loebet, spilleren er paa vej til; null, naar arket lukkes. */
  nextName: string | null;
  busy: boolean;
  saving: boolean;
  /** Hvorfor truppen ikke kan gemmes, som den er: saa er Gem graa. */
  reason: string | null;
  /** Hvorfor det sidste gem gik galt. */
  error: string | null;
  /** Fejlen er læst op før: så siges den ikke igen, fordi spørgsmålet åbnes. */
  errorHeard?: boolean;
  /** Plads til taktikkens egen forklaring og genveje efter et gem, der gik galt. */
  errorSlot: ((el: HTMLElement | null) => void) | null;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const { t } = useTranslation("planning");
  const boxRef = useRef<HTMLDivElement>(null);
  // Layout-effekt: oprydningen koerer, foer knappen er vaek, ellers naar arkets fokusvagt at flytte tastaturet.
  useLayoutEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    box?.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      // Kun hvis tastaturet stadig er her: har spilleren selv flyttet det, bliver det der.
      const now = document.activeElement;
      if (from?.isConnected && (!now || now === document.body || box?.contains(now))) from.focus({ preventScroll: true });
    };
  }, []);
  // Knapperne er slukket, mens der gemmes, og mister tastaturet: gik gemmet galt, faar spoergsmaalet det igen.
  useEffect(() => {
    if (!busy && document.activeElement === document.body) boxRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [busy]);
  const button = "min-h-11 grow shrink-0 whitespace-nowrap";
  return (
    <div
      ref={boxRef}
      role="alertdialog"
      aria-labelledby="planning-unsaved-text"
      aria-describedby={reason ? "planning-unsaved-reason" : undefined}
      data-testid="planning-unsaved-bar"
      className="border-t border-cz-border bg-cz-card px-3 py-2"
    >
      <p id="planning-unsaved-text" className="text-[13px] text-cz-1">
        <span className="font-semibold">{t("unsavedBar.text", { race: raceName })}</span>
        {nextName ? <span className="text-cz-2"> {t("unsavedBar.next", { race: nextName })}</span> : null}
      </p>
      {reason && <p id="planning-unsaved-reason" className="mt-0.5 text-xs text-cz-danger">{reason}</p>}
      {error && !reason && <p role={errorHeard ? undefined : "alert"} className="mt-0.5 text-xs text-cz-danger">{error}</p>}
      {errorSlot && <div ref={errorSlot} className="mt-1 empty:hidden" />}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={onStay} disabled={busy} className={button}>
          {t("unsavedBar.stay")}
        </Button>
        <Button variant="secondary" size="sm" onClick={onDiscard} disabled={busy} className={button}>
          {t("unsavedBar.discard")}
        </Button>
        <Button variant="primary" size="sm" onClick={onSave} loading={saving} disabled={busy || !!reason} className={button}>
          {t(nextName ? "unsavedBar.saveAndOpen" : "unsavedBar.saveAndClose")}
        </Button>
      </div>
    </div>
  );
}
