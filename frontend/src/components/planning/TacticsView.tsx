// #7535 runde 3 · Taktik-visningen paa planlaegningssiden. Det ER loebssidens taktik-fane (RaceTacticsTab
// med etapeplanen StagePlanBoard, spec 2026-10-25-taktik-roller-design §11): samme endpoints, samme
// gem og samme validering. En plan lavet her staar paa loebssiden, og omvendt. Ingen ny formel, intet
// nyt skema. Etapen foelger ruteprofilen over visningen (pile og prikker), saa der kun er én etapevaelger.
//
// Taktikken bygger paa den GEMTE trup (serveren laeser holdets udtagelse). Har spilleren ugemte
// aendringer i truppen, siger visningen det, foer der saettes taktik paa en trup der ikke findes endnu.
// Fladen holder visningen monteret, naar spilleren skifter til Trup eller Formtop, saa en taktik-kladde
// overlever et visningsskift; et loebsskift med en kladde fanges af sidens bjaelke for ugemte aendringer.
//
// Hovedets ene guld-knap (ejervalg 16/11, punkt 8 B) gemmer taktikken: fanens egen gem-knap skjules her og
// trykkes af hovedets "Gem taktik", saa der kun er ét guld i visningen. Samme gem, samme validering. Det er
// en bro, indtil den faelles taktik-komponent (punkt 1, #8289) giver et gem udefra. Siden #8350 tegnes
// fanen med den faelles komponent (v6c); broen rammer stadig panelets eneste guld-knap.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { RaceTacticsTab, Button } from "./primitives.ts";
import { V6TacticsSavedContext, V6TacticsSummaryContext } from "../race/v6/v6TacticsSaved.ts";
import { V6TacticsResultsHiddenContext } from "../race/v6/v6TacticsSpoiler.ts";
import { TacticsAskOpenContext, TacticsLayoutContext, TacticsStatusSlotContext, TacticsUndoHostContext, TacticsSaveRefContext, type TacticsHostSave, type TacticsHostSaveResult, type TacticsUndoHost } from "../tactics/tacticsLayout.ts";
import type { StageProfileRow } from "../../lib/planningWorkbenchData.ts";

type SummaryReport = (summary: { stage: number; assistant: number } | null) => void;

/** Det, vaerten giver fanen ud over kladden (stabile vaerdier). */
export interface TacticsExtras {
  /** Elementet ved vaertens gem-knap, hvor gem-status og fejl skal staa. Null: panelets egen bund. */
  statusSlot: HTMLElement | null;
  /** #8419: pladsen ved værtens Gem til Kassér taktik. Undefined: panelets egen bund (telefonen). */
  undoHost: TacticsUndoHost | undefined;
  /** Telefonen: panelets egen faste gem-bjaelke (med maerket) er den ene gem-knap. */
  ownSaveBar: boolean;
  /** Telefonens spørgsmål om ugemte ændringer står i stedet for gem-bjælken (#8419). */
  saveBarHidden: boolean;
  /** Arket ligger over appens menu, saa bjaelken skal helt i bund. */
  barAtBottom: boolean;
  /** Spoiler-skjoldet skjuler den viste etape. */
  resultsHidden: boolean;
  onSummary: SummaryReport;
}

export interface TacticsViewHandle {
  /** Tryk fanens eget gem (samme kald og validering som paa loebssiden). False = intet at gemme. */
  save: () => boolean;
  /** Gem fanens kladde uden dens knap og vent på svaret (#8419). "kept" = noget er stadig ugemt. */
  saveDraft: () => Promise<TacticsHostSaveResult>;
  /** Er fanen selv i gang med et gem? */
  saving: () => boolean;
  /** Venter fanen på svar om kaptajnen, mens den er skjult? Så skal den vises, før der gemmes. */
  questionHidden: () => boolean;
}

// Fanens egen guld-knap er dens eneste primaere knap (variant primary = bg-cz-accent).
const TAB_SAVE = '[data-testid="race-tactics-tab"] button.bg-cz-accent';

const TacticsView = forwardRef<TacticsViewHandle, {
  /** Taeller op ved hvert gemt trup-skift, saa fanen henter den nye trup. */
  squadVersion: number;
  raceId: string;
  profiles: StageProfileRow[];
  /** Etapen ruteprofilen viser (0-baseret). */
  stageIndex: number;
  isStageRace: boolean;
  squadDirty: boolean;
  /** Antal ryttere i den gemte trup. */
  savedCount: number;
  onShowSquad: () => void;
  /** Kan fanens gem trykkes lige nu (der er en kladde, intet kald koerer)? Hovedets knap foelger det. */
  onCanSave?: (canSave: boolean) => void;
  /** Har fanen en ugemt taktik-kladde? Ogsaa naar dens gem ikke kan trykkes (#9504). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Taktikken er gemt: etapestriben hentes igen. Skal vaere stabil. */
  onSaved?: () => void;
  extras?: TacticsExtras;
}>(function TacticsView({
  raceId,
  profiles,
  stageIndex,
  isStageRace,
  squadDirty,
  savedCount,
  squadVersion,
  onShowSquad,
  onCanSave,
  onDirtyChange,
  onSaved,
  extras,
}, ref) {
  const boxRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<TacticsHostSave | null>(null);
  useImperativeHandle(ref, () => ({
    save: () => {
      const button = boxRef.current?.querySelector<HTMLButtonElement>(TAB_SAVE);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    saveDraft: async () => saveRef.current?.save(),
    saving: () => saveRef.current?.saving === true,
    questionHidden: () => {
      const found = [...(boxRef.current?.querySelectorAll('[data-testid="captain-how-long"]') ?? [])];
      // Er fanen fremme, viser den selv spørgsmålet, også når det står i den vælger, der ikke ses (tabel eller telefon).
      return found.length > 0 && boxRef.current?.getClientRects().length === 0;
    },
  }), []);
  // Hovedets knap er aktiv, naar fanens skjulte gem er det (fanen afgoer selv, om der er noget at gemme).
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !onCanSave) return undefined;
    const report = () => {
      const button = box.querySelector<HTMLButtonElement>(TAB_SAVE);
      onCanSave(!!button && !button.disabled);
    };
    report();
    if (typeof MutationObserver === "undefined") return undefined;
    const mo = new MutationObserver(report);
    mo.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "class"] });
    return () => {
      mo.disconnect();
      onCanSave(false);
    };
  }, [onCanSave, savedCount]);
  return (
    <TacticsSaveRefContext.Provider value={saveRef}>
      <TacticsBody boxRef={boxRef} {...{ raceId, profiles, stageIndex, isStageRace, squadDirty, savedCount, squadVersion, onShowSquad, onDirtyChange, onSaved, extras }} />
    </TacticsSaveRefContext.Provider>
  );
});

export default TacticsView;

function TacticsBody({
  boxRef,
  raceId,
  profiles,
  stageIndex,
  isStageRace,
  squadDirty,
  savedCount,
  squadVersion,
  onShowSquad,
  onDirtyChange,
  onSaved,
  extras,
}: {
  boxRef: RefObject<HTMLDivElement | null>;
  /** Taeller op ved hvert gemt trup-skift, saa fanen henter den nye trup. */
  squadVersion: number;
  raceId: string;
  profiles: StageProfileRow[];
  /** Etapen ruteprofilen viser (0-baseret). */
  stageIndex: number;
  isStageRace: boolean;
  squadDirty: boolean;
  /** Antal ryttere i den gemte trup. */
  savedCount: number;
  onShowSquad: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
  extras?: TacticsExtras;
}) {
  const { t } = useTranslation("planning");
  const profileByStage = useMemo(() => {
    const out: Record<number, StageProfileRow> = {};
    for (const p of profiles) out[Number(p.stage_number ?? 1)] = p;
    return out;
  }, [profiles]);
  const stageNumber = Number(profiles[stageIndex]?.stage_number ?? stageIndex + 1);

  if (savedCount === 0) {
    return (
      <div ref={boxRef} className="border-t border-cz-border px-4 py-5" data-testid="planning-tactics-empty">
        <p className="text-sm font-semibold text-cz-1">{t("tactics.noSquad.title")}</p>
        <p className="mt-0.5 text-xs text-cz-2">{t("tactics.noSquad.description")}</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={onShowSquad}>
          {t("views.squad")}
        </Button>
      </div>
    );
  }

  return (
    <div
      ref={boxRef}
      // Ruteprofilen staar allerede over visningen: fanens egen tynde profilraekke skjules (etapeplanens
      // profil med stigningsvalg bliver, den er en del af planen). Fanens kort faar ingen ekstra ramme.
      className={`border-t border-cz-border [&_[data-testid=race-stage-profile-row]]:hidden [&_[data-testid=race-tactics-tab]]:rounded-none [&_[data-testid=race-tactics-tab]]:border-0 ${extras?.ownSaveBar ? "" : "[&_[data-testid=race-tactics-tab]_button.bg-cz-accent]:hidden [&_div:has(>[data-tactics-phone-save])]:hidden"} ${extras?.saveBarHidden ? "[&_[data-testid=race-tactics-tab]_button.bg-cz-accent]:hidden [&_div:has(>[data-tactics-phone-save])]:hidden" : ""} ${extras?.barAtBottom ? "[--cz-mobile-nav-offset:0px]" : ""}`}
      data-testid="planning-tactics"
    >
      {squadDirty && (
        <p className="border-b border-cz-border px-4 py-2 text-xs text-cz-warning" role="status">
          {t("tactics.squadUnsaved")}
        </p>
      )}
      {/* Mens truppen er ugemt, skjules fanen (den viser den gemte trup), men den forbliver monteret, saa
          en taktik-kladde ikke forsvinder. Et gem af truppen henter fanen paa ny (squadVersion). */}
      <div hidden={squadDirty}>
        {/* #8350: samme faelles taktik-komponent som loebssiden v6 (wireframe v6c, #8297), ikke den gamle. */}
        <TacticsLayoutContext.Provider value="v6c"><V6TacticsSavedContext.Provider value={onSaved ?? null}><V6TacticsSummaryContext.Provider value={extras?.onSummary ?? null}><V6TacticsResultsHiddenContext.Provider value={extras?.resultsHidden ?? false}><TacticsStatusSlotContext.Provider value={extras?.statusSlot ?? null}><TacticsAskOpenContext.Provider value={extras?.saveBarHidden ?? false}><TacticsUndoHostContext.Provider value={extras?.undoHost}>
          <RaceTacticsTab
            key={`${raceId}:${squadVersion}`}
            raceId={raceId}
            profileByStage={profileByStage}
            stage={isStageRace ? stageNumber : null}
            hideStagePicker={isStageRace}
            onDirtyChange={onDirtyChange}
          />
        </TacticsUndoHostContext.Provider></TacticsAskOpenContext.Provider></TacticsStatusSlotContext.Provider></V6TacticsResultsHiddenContext.Provider></V6TacticsSummaryContext.Provider></V6TacticsSavedContext.Provider></TacticsLayoutContext.Provider>
      </div>
    </div>
  );
}
