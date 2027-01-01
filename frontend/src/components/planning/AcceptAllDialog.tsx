// #8419 (ejer 1/1): "Acceptér alle" laaser straks de forslag, hvis formtop allerede er begyndt. Det siges foerst, med
// antal pr. loeb. De samme forslag accepteres som foer; kun spoergsmaalet er nyt.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import ModalBase from "../ui/Modal.jsx";
import { Button } from "./primitives.ts";

const Modal = ModalBase as (props: any) => any;

export default function AcceptAllDialog({ open, total, locking, onConfirm, onCancel }: {
  open: boolean;
  total: number;
  locking: { count: number; byRace: Array<{ id: string; name: string; count: number }> };
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["planner", "races"]);
  const bodyId = useId();
  return (
    <Modal
      open={open}
      onClose={onCancel}
      size="sm"
      title={t("formPlan.lockAsk.title", { count: total })}
      titleClassName="font-data text-lg font-bold leading-tight tracking-[-0.01em] text-cz-1"
      ariaDescribedby={bodyId}
      closeLabel={t("races:racehub.dismiss")}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>{t("formPlan.lockAsk.cancel")}</Button>
          <Button type="button" variant="primary" onClick={onConfirm} data-testid="form-accept-all-confirm">{t("assistant.acceptAll")}</Button>
        </>
      }
    >
      <p id={bodyId} className="mb-3 text-cz-2">{t("formPlan.lockAsk.body", { count: locking.count, total })}</p>
      <ul className="divide-y divide-cz-border rounded-cz border border-cz-border">
        {locking.byRace.map((race) => (
          <li key={race.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="text-cz-1">{race.name}</span>
            <span className="whitespace-nowrap text-xs tabular-nums text-cz-2">{t("squad.count", { count: race.count })}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
