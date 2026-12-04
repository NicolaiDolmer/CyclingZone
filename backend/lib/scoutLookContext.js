// #3854 (ejer 4/12, A2): hvilken spejder lavede et kig, og hvor god var den?
//
// Med kontakten scout_per_staff_3854 tændt gemmer et kig spejderen fra den
// opgave, der lavede det (scout_actions.staff_id), og potentiale-skønnet bruger
// den spejders niveau i stedet for holdets bedste. Slukket: intet ændres
// (staffId null, scoutTier undefined = writerens eget opslag som før).
// Eget modul (ikke scoutAssignmentService.js), så target-modningen ikke får en
// import-cirkel gennem servicen.
import { isScoutPerStaffEnabled } from "./scoutPerStaffFlag.js";

export async function scoutLookContext(supabase, assignment) {
  const perStaff = await isScoutPerStaffEnabled(supabase);
  const staffId = perStaff ? (assignment?.staff_id ?? null) : null;
  if (!staffId) return { perStaff, staffId: null, scoutTier: undefined };
  // Kaldes efter opgavens claim, så et opslag må aldrig vælte modningen: ved fejl
  // gemmes spejderen stadig, og niveauet falder tilbage til holdets bedste.
  const { data, error } = await supabase.from("team_staff").select("tier").eq("id", staffId).maybeSingle();
  if (error) {
    console.error(`  scoutLookContext: team_staff ${staffId}: ${error.message}`);
    return { perStaff, staffId, scoutTier: undefined };
  }
  // Rækken er slettet: kigget tæller, men niveauet falder tilbage til holdets bedste.
  if (!data) return { perStaff, staffId: null, scoutTier: undefined };
  return { perStaff, staffId, scoutTier: Number(data.tier) || undefined };
}
