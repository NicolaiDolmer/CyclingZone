// #8419 (ejervalg 1/1): Afmeld paa Planlaegning spoerger foerst. Samme vindue og samme knapper som "Ryd alle
// udtagelser?" (ClearAllDialog): den sikre vej er den fremhaevede, og afmeldingen er roed.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import Modal from "../ui/Modal.jsx";
import Button from "../ui/Button.jsx";

type Props = { open: boolean; raceName: string; unsaved: boolean; busy: boolean; onCancel: () => void; onConfirm: () => void };

export default function WithdrawDialog({ open, raceName, unsaved, busy, onCancel, onConfirm }: Props) {
  // Den gamle side venter ikke paa teksterne til Planlaegning, saa vinduet aabner foerst, naar de er hentet.
  const { t, ready } = useTranslation(["planning", "races"]);
  const bodyId = useId();
  return (
    <Modal
      open={open && ready}
      onClose={onCancel}
      size="sm"
      title={t("withdrawAsk.title")}
      closeLabel={t("races:racehub.dismiss")}
      ariaDescribedby={bodyId}
      footer={
        <>
          <Button variant="danger" onClick={onConfirm} disabled={busy} data-testid="planning-withdraw-confirm">
            {t("withdrawAsk.confirm")}
          </Button>
          <Button variant="primary" onClick={onCancel} autoFocus>
            {t("withdrawAsk.cancel")}
          </Button>
        </>
      }
    >
      <div id={bodyId} className="space-y-2">
        <p>{t("withdrawAsk.body", { race: raceName })}</p>
        {unsaved && <p className="text-cz-warning-t">{t("withdrawAsk.unsaved")}</p>}
      </div>
    </Modal>
  );
}
