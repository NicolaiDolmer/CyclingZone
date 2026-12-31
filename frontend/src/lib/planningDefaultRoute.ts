// #8419 · Hvor en fane paa den gamle planlaegningsside foerer hen, naar den nye side er standard
// (kontakten planning_v2_default_8419). Ren logik, saa den kan testes med `node --test`.

const WORKBENCH_PATH = "/planning/workbench";

/**
 * Adressen paa den nye side for en fane, eller null, naar fanen bliver paa den gamle side (Strategi).
 *   selection  Uge, eller Saeson for ?view=season
 *   calendar   Maaned. Forsiden, beskeder og kortet om foerste loeb linker til ?tab=calendar;
 *              kalenderens egen ?view=table foelger med.
 *   form       Saeson med linsen Form (?lens=form); den gamle ?view=season er kurven (?form=season).
 */
export function planningDefaultTarget(tab: string, params: URLSearchParams): string | null {
  const next = new URLSearchParams(params);
  next.delete("tab");
  if (tab === "selection") {
    if (next.get("view") === "season") next.set("mode", "season");
    next.delete("view");
    // Et bestemt loeb aabner i Uge; dagen alene aabner dagens loeb side om side.
    if (next.has("race")) next.delete("day");
  } else if (tab === "calendar") {
    next.set("mode", "month");
  } else if (tab === "form") {
    if (next.get("view") === "season") next.set("form", "season");
    next.delete("view");
    next.set("mode", "season");
    next.set("lens", "form");
  } else {
    return null;
  }
  const qs = next.toString();
  return qs ? `${WORKBENCH_PATH}?${qs}` : WORKBENCH_PATH;
}
