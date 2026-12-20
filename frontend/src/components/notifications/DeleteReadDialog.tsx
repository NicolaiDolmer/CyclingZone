// #9447: bekræftelsen bag "Slet læste" i indbakken. Sletningen kan ikke fortrydes,
// og listens rækker ligger lige under knapperne. Derfor tre værn mod dobbelttryk:
//   1. Dialogen bliver stående med optaget knap, til kaldet er færdigt. Imens
//      lukker Annullér, kryds, Escape og klik udenfor den ikke.
//   2. Når den lukker, ligger en usynlig flade kort over siden, så det ekstra
//      tryk ikke rammer en besked (åbner den eller sletter en ulæst).
//   3. Det andet klik fra et dobbeltklik på knappen i sidehovedet tæller ikke.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal } from "../ui";
import Portal from "../ui/Portal.jsx";

/** Windows' standardtid for et dobbeltklik; det længste af de almindelige. */
export const DOUBLE_PRESS_MS = 500;

const BODY_ID = "delete-read-consequence";

export interface DeleteReadDialogProps {
  open: boolean;
  onClose: () => void;
  /** Selve sletningen. Dialogen venter på den og viser ikke selv fejl. */
  onConfirm: () => Promise<unknown>;
  /** Hvor fokus går hen, når knappen, der åbnede dialogen, er væk. */
  getFocusTarget: () => HTMLElement | null | undefined;
}

export default function DeleteReadDialog({ open, onClose, onConfirm, getFocusTarget }: DeleteReadDialogProps) {
  const { t } = useTranslation("notifications");
  const { t: tCommon } = useTranslation("common");
  const [busy, setBusy] = useState(false);
  const [shielded, setShielded] = useState(false);
  const busyRef = useRef(false);
  const openedAt = useRef(0);
  const wasOpen = useRef(false);
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const focusTarget = useRef(getFocusTarget);

  useEffect(() => {
    focusTarget.current = getFocusTarget;
  });

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      openedAt.current = performance.now();
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    // Modal har allerede givet fokus tilbage til knappen, hvis den stadig findes.
    if (!document.activeElement || document.activeElement === document.body) focusTarget.current()?.focus();
  }, [open]);

  useEffect(() => {
    if (!shielded) return undefined;
    const timer = window.setTimeout(() => setShielded(false), DOUBLE_PRESS_MS);
    return () => window.clearTimeout(timer);
  }, [shielded]);

  const justOpened = () => performance.now() - openedAt.current < DOUBLE_PRESS_MS;

  function close() {
    setShielded(true);
    onClose();
  }

  // Klik sender en event med, Escape gør ikke: Escape virker med det samme.
  function requestClose(event?: unknown) {
    if (busyRef.current || (event && justOpened())) return;
    close();
  }

  async function confirm() {
    if (busyRef.current || justOpened()) return;
    busyRef.current = true;
    // Den optagede knap kan ikke holde fokus; hold det i dialogen, så Tab ikke
    // løber ud i siden bagved.
    bodyRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      busyRef.current = false;
      setBusy(false);
      close();
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title={t("confirmDeleteRead.title")}
        titleClassName="font-data text-lg font-bold leading-tight tracking-[-0.01em] text-cz-1"
        ariaDescribedby={BODY_ID}
        closeLabel={tCommon("actions.close")}
        size="sm"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={requestClose} disabled={busy}>
              {tCommon("actions.cancel")}
            </Button>
            <Button variant="danger" size="sm" onClick={confirm} loading={busy}>
              {t("actions.deleteRead")}
            </Button>
          </>
        }
      >
        <p id={BODY_ID} ref={bodyRef} className="text-sm text-cz-2">{t("confirmDeleteRead.body")}</p>
      </Modal>
      {shielded && (
        <Portal>
          {/* preventDefault: trykket må heller ikke flytte fokus væk igen. */}
          <div
            aria-hidden="true"
            data-testid="delete-read-shield"
            className="fixed inset-0 z-modal"
            onMouseDown={(event) => event.preventDefault()}
          />
        </Portal>
      )}
    </>
  );
}
