// #9951 · Løbssidens ene taktikknap. Guld kun når der mangler noget; en gemt plan er
// en sekundær knap med flueben. Teksten siger hvad spilleren kan gøre, aldrig "x af 3".
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, CheckIcon } from "./v6/v6Ui.ts";
import type { TacticsButtonState } from "./v6/racePageV6Model.ts";

export interface TacticsAction {
  state: TacticsButtonState;
  /** Etapen i et etapeløb; null = endagsløb. */
  stage: number | null;
  /** Låsetid, når den ikke allerede står ved knappen (etapesiden uden v6). */
  locksAt?: string | null;
  onClick: () => void;
}

export default function TacticsButton({ state, stage, locksAt = null, onClick, size = "md" }: TacticsAction & { size?: "sm" | "md" }): ReactNode {
  const { t } = useTranslation("races");
  let label = t(`tacticsButton.${state}`);
  // Ryttere udtages til hele løbet, så den tekst får ingen etape.
  if (stage != null && state !== "riders") label = t("tacticsButton.forStage", { number: stage, label });
  if (locksAt) label = t("tacticsButton.locks", { label, time: locksAt });
  const quiet = state === "saved" || state === "loading";
  return (
    <Button variant={quiet ? "secondary" : "primary"} size={size} fullWidth className="sm:w-auto" onClick={onClick}>
      {state === "saved" && <CheckIcon size={16} className="shrink-0" aria-hidden="true" />}
      <span data-tactics-button={state}>{label}</span>
    </Button>
  );
}
