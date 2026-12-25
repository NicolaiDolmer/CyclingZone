// #8297/#8298 · "Today's plan" i wireframe v6c: holdets fem planer som kort (ét valg for hele
// holdet). Samme planer, samme regler og samme handling som TeamPlanChoices7864
// (buildTeamPlan bygger dem; et valg lægger kun en kladde, gemmes af panelets guldknap).
// Det valgte kort (guld-tekst på 10 % guld) afledes af værten ud fra rytternes planer
// (teamPlanFingerprint), så det står der også efter et gem.
// På en smal flade står kortene under hinanden, og kun det valgte viser sin forklaring.
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import AnchoredPanel from "../ui/AnchoredPanel.tsx";
import { useDismiss as useDismissJs } from "../ui/useDismiss.js";
import { TeamPlanSheetContext } from "./tacticsLayout.ts";
import { TEAM_PLAN_KINDS, type TeamPlanKind, type TeamPlanResult } from "../race/tacticsReady7864.ts";
import { ChevronRightIcon as ChevronRightIconJs } from "../ui/index.js";

const ChevronRightIcon = ChevronRightIconJs as unknown as (props: { size?: number; "aria-hidden"?: "true" }) => ReactNode;

const useDismiss = useDismissJs as unknown as (ref: { current: HTMLElement | null }, onDismiss: () => void, active: boolean) => void;

/** Kortet mangler en rytter i den rolle, planen bygger på (Spurt uden sprinter, klassementet uden kaptajn). */
export interface TeamPlanRiderPick {
  /** "Vælg, hvem holdet skal spurte for." */
  text: string;
  /** "Vælg sprinter" */
  action: string;
  title: string;
  note: string;
  columns: { rider: string; role: string; routeMatch: string };
  riders: Array<{ id: string; name: string; role: string; routeMatch: number | null }>;
  onPick: (riderId: string) => void;
}

export interface TeamPlanCardsProps {
  groupLabel: string;
  plans: Record<TeamPlanKind, TeamPlanResult | null>;
  active: TeamPlanKind | null;
  disabled: boolean;
  /** Kortets navn ("Ride for GC with Yamada"). */
  name: (kind: TeamPlanKind, plan: TeamPlanResult | null) => string;
  /** Kortets forklaring (wireframets tekst). */
  description: (kind: TeamPlanKind) => string;
  /** Hvorfor et kort ikke kan vælges (ingen kaptajn, ingen spurtkaptajn), ellers null. */
  unavailable: (kind: TeamPlanKind) => string | null;
  /** Rytterlisten til et kort, der ikke kan vælges, før en rytter har rollen; ellers null. */
  riderPick?: (kind: TeamPlanKind) => TeamPlanRiderPick | null;
  onApply: (plan: TeamPlanResult) => void;
}

const CARD = "flex min-h-11 flex-col items-start gap-1 rounded-cz border px-3 py-2.5 text-left transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50";

function RiderList({ pick }: { pick: TeamPlanRiderPick }) {
  const head = "py-2 text-xs text-cz-3";
  return (
    <>
      <p className="m-0 px-3 py-2.5 text-sm font-semibold text-cz-1">{pick.title}</p>
      <div className="grid grid-cols-[minmax(6rem,1fr)_fit-content(6rem)_min-content] gap-x-3">
        <div aria-hidden="true" className="col-span-3 grid grid-cols-subgrid border-t border-cz-border px-3">
          <span className={head}>{pick.columns.rider}</span>
          <span className={head}>{pick.columns.role}</span>
          <span className={`${head} text-right`}>{pick.columns.routeMatch}</span>
        </div>
        {pick.riders.map((r) => (
          <button
            key={r.id}
            type="button"
            data-testid={`team-plan-rider-${r.id}`}
            onClick={() => pick.onPick(r.id)}
            className="col-span-3 grid min-h-9 grid-cols-subgrid items-center border-t border-cz-border px-3 py-1.5 text-left hover:bg-cz-subtle [@media(max-width:640px),(pointer:coarse)]:min-h-11"
          >
            <span className="min-w-0 wrap-anywhere text-sm text-cz-1">{r.name}</span>
            <span className="text-xs text-cz-2">{r.role}</span>
            <span className="text-right font-data text-sm font-semibold tabular-nums text-cz-1"><span className="sr-only">{pick.columns.routeMatch} </span>{r.routeMatch ?? "—"}</span>
          </button>
        ))}
      </div>
      <p className="m-0 border-t border-cz-border px-3 py-2.5 text-xs leading-snug text-cz-2">{pick.note}</p>
    </>
  );
}

function PickCard({ kind, name, pick, disabled, open, inSheet, onToggle }: { kind: TeamPlanKind; name: string; pick: TeamPlanRiderPick; disabled: boolean; open: boolean; inSheet: boolean; onToggle: (open: boolean) => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useDismiss(box, () => { if (box.current?.contains(document.activeElement)) trigger.current?.focus(); onToggle(false); }, open && !inSheet);
  return (
    <div ref={box} className="relative flex flex-col gap-2">
      <button
        ref={trigger}
        type="button"
        aria-haspopup={inSheet ? undefined : "dialog"}
        aria-expanded={open}
        disabled={disabled}
        data-testid={`team-plan-${kind}`}
        onClick={() => onToggle(!open)}
        className={`${CARD} w-full grow border-cz-border bg-cz-card hover:bg-cz-subtle`}
      >
        <span className="text-sm font-semibold leading-snug text-cz-1">{name}</span>
        <span className="text-xs leading-snug text-cz-2">{pick.text}</span>
        <span className="inline-flex items-center gap-1 text-xs font-semibold leading-snug text-cz-accent-t">{pick.action}<ChevronRightIcon size={12} aria-hidden="true" /></span>
      </button>
      {open && (inSheet
        ? <div role="group" aria-label={pick.title} data-testid="team-plan-riders" className="overflow-hidden rounded-cz border border-cz-border bg-cz-card"><RiderList pick={pick} /></div>
        : <AnchoredPanel role="dialog" aria-label={pick.title} data-testid="team-plan-riders" className="cz-menu-panel absolute left-0 top-full z-dropdown mt-1 w-80 overflow-hidden rounded-cz border border-cz-border bg-cz-elevated"><RiderList pick={pick} /></AnchoredPanel>)}
    </div>
  );
}

export default function TeamPlanCards({ groupLabel, plans, active, disabled, name, description, unavailable, riderPick, onApply }: TeamPlanCardsProps) {
  const inSheet = useContext(TeamPlanSheetContext);
  const [openPick, setOpenPick] = useState<TeamPlanKind | null>(null);
  const picks = new Map(TEAM_PLAN_KINDS.map((kind) => [kind, plans[kind] ? null : riderPick?.(kind) ?? null]));
  // Når en rytter er valgt, lukker listen for altid (også på næste etape), og kortet får fokus igen.
  const grid = useRef<HTMLDivElement | null>(null);
  const [picked, setPicked] = useState<TeamPlanKind | null>(null);
  useEffect(() => {
    if (!picked) return;
    if (!inSheet) grid.current?.querySelector<HTMLElement>(`[data-testid="team-plan-${picked}"]`)?.focus();
    setPicked(null);
  }, [picked, inSheet]);
  const open = openPick && picks.get(openPick) && !disabled ? openPick : null;
  // I telefonens ark er listen trin 2: kun kortet og rytterne. Et tryk på kortet går tilbage.
  const kinds = inSheet && open ? [open] : TEAM_PLAN_KINDS;
  return (
    <div ref={grid} data-testid="team-plan-choices" role="group" aria-label={groupLabel} className={`grid grid-cols-1 gap-1.5 sm:gap-2 ${inSheet && open ? "" : "sm:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]"}`}>
      {kinds.map((kind) => {
        const plan = plans[kind];
        const pick = picks.get(kind);
        if (pick) return <PickCard key={kind} kind={kind} name={name(kind, plan)} pick={{ ...pick, onPick: (id) => { setOpenPick(null); setPicked(kind); pick.onPick(id); } }} disabled={disabled} open={open === kind} inSheet={inSheet} onToggle={(next) => setOpenPick(next ? kind : null)} />;
        const selected = active === kind;
        const why = plan ? null : unavailable(kind);
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={selected}
            disabled={disabled || !plan}
            title={why ?? undefined}
            data-testid={`team-plan-${kind}`}
            onClick={selected ? undefined : () => { if (plan) onApply(plan); }}
            className={`${CARD} ${
              selected ? "cursor-default border-cz-accent/40 bg-cz-accent/10" : "border-cz-border bg-cz-card hover:bg-cz-subtle"
            }`}
          >
            <span className={`text-sm font-semibold leading-snug ${selected ? "text-cz-accent-t" : "text-cz-1"}`}>{name(kind, plan)}</span>
            <span className={`text-xs leading-snug text-cz-2 ${selected ? "" : "hidden sm:block"}`}>{description(kind)}</span>
          </button>
        );
      })}
    </div>
  );
}
