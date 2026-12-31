// #7535 · Kontakten til den nye planlaegningsside (app_config-noeglen planning_workbench, off|beta|on).
//
// Serveren evaluerer off|beta|on mod viewerens beta-status og svarer en enkelt boolean pr. noegle
// (GET /api/feature-flags). Standard er slukket: uden en raekke i app_config, ved en fejl og under
// hentningen er svaret "ikke tilsluttet", og den nuvaerende planlaegningsside staar uaendret.
// Hentes pr. komponent-instans og caches aldrig paa tvaers af brugere (et brugerskift i samme fane
// maa aldrig arve det forrige svar, jf. #7849).
import { useEffect, useState } from "react";
import { fetchKnownPlayerFeatureFlags } from "./playerFeatureFlags.js";
import { readPlayerFeatureFlags } from "./featureFlagRequests.ts";

export const PLANNING_WORKBENCH_FLAG_KEY = "planning_workbench";
// #8419: naar baade denne og planning_workbench er taendt, er den nye side standard paa /planning.
export const PLANNING_V2_DEFAULT_FLAG_KEY = "planning_v2_default_8419";

interface PlanningFlags {
  workbench: boolean;
  v2Default: boolean;
  /** Falsk, naar kontakterne ikke kunne laeses. De to andre er saa slukkede, uden at nogen har slukket dem. */
  known: boolean;
}

/**
 * null = hentes endnu, false = LAEST som slukket. Kan kontakterne ikke laeses, bliver spilleren paa den nye side
 * (#8419): en fejl paa nettet maa ikke sende ham til den gamle side midt i arbejdet.
 */
export function usePlanningWorkbenchFlag(): boolean | null {
  const flags = usePlanningFlags();
  return flags && (flags.workbench || !flags.known);
}

/**
 * Var den nye side standard ved det seneste svar, uanset hvor gammelt det er? Saa venter /planning kort paa det nye
 * svar i stedet for at vise den gamle side foerst (#8419).
 */
export function newPlanningWasDefault(): boolean {
  return planningFlagsFrom(readPlayerFeatureFlags.peek(Infinity)).v2Default;
}

/**
 * #8419: begge planlaegnings-kontakter i ét kald. null = hentes endnu. v2Default er kun sand, naar
 * ogsaa planning_workbench er taendt (den nye side findes ikke uden den).
 */
function planningFlagsFrom(all: Record<string, boolean> | null | undefined): PlanningFlags {
  const workbench = all?.[PLANNING_WORKBENCH_FLAG_KEY] === true;
  return { workbench, v2Default: workbench && all?.[PLANNING_V2_DEFAULT_FLAG_KEY] === true, known: all != null };
}

/**
 * Kan kontakterne ikke laeses, gaelder det seneste svar for samme login, uanset alder: slukket er stadig slukket, og
 * taendt giver stadig vejen til den nye side. Begge planlaegningssider bruger samme svar her, saa de kan ikke sende
 * spilleren frem og tilbage.
 */
function flagsAfterFailedRead(): PlanningFlags {
  return planningFlagsFrom(readPlayerFeatureFlags.peek(Infinity));
}

export function usePlanningFlags(): PlanningFlags | null {
  // #9504: har appen allerede svaret for denne spiller (den faelles laesning, samme TTL og samme login), bruges
  // det med det samme, saa siden hverken venter eller viser den gamle side foer den nye. Fjernes, naar den nye
  // side er taendt for alle.
  const [flags, setFlags] = useState<PlanningFlags | null>(() => {
    const known = readPlayerFeatureFlags.peek();
    return known ? planningFlagsFrom(known) : null;
  });
  useEffect(() => {
    let cancelled = false;
    fetchKnownPlayerFeatureFlags().then((all) => {
      if (cancelled) return;
      // Et svar, vi allerede har, gaelder, til et nyt er laest.
      setFlags((prev) => (all ? planningFlagsFrom(all) : prev ?? flagsAfterFailedRead()));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return flags;
}
