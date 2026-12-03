// #9118: rytterdatabasen viser admin det samme som en spiller.
//
// RLS-politikken "Public read riders" skjuler tilbudte, endnu ikke hentede
// akademi-kandidater (offered_intake_rider_ids(), #1743/#6341) for alle UNDTAGEN
// admin. Admin beholder den ekstra adgang på admin-siderne, men i rytter-
// databasen skal admin se spillerens liste. Derfor henter siden mængden for
// admin og udelukker den i forespørgslen. For spillere er listen tom: RLS
// skjuler allerede rækkerne, så der spares et ekstra kald.
//
// Rent modul (ingen JSX eller Vite-env), så node --test kan importere det.

/**
 * Id'erne admin skal have skjult i rytterdatabasen. Tom liste for spillere.
 * Fejler opslaget, returneres en tom liste (admin ser så den gamle visning),
 * så siden aldrig bliver tom pga. et hjælpekald.
 */
export async function loadPlayerHiddenRiderIds(supabase, userId) {
  if (!userId) return [];
  try {
    const { data: me, error: roleError } = await supabase
      .from("users").select("role").eq("id", userId).maybeSingle();
    if (roleError) throw roleError;
    if (me?.role !== "admin") return [];
    const { data, error } = await supabase.rpc("offered_intake_rider_ids");
    if (error) throw error;
    return (data || [])
      .map((row) => (typeof row === "string" ? row : row?.offered_intake_rider_ids))
      .filter((id) => typeof id === "string" && id.length > 0);
  } catch (err) {
    console.error("load hidden rider ids failed:", err?.message || err);
    return [];
  }
}

/**
 * Udelukker id'erne fra en PostgREST-forespørgsel. `column` er "id" eller
 * "riders.id" når riders er embedded (evne-sorteringen).
 */
export function excludeRiderIds(query, ids, column = "id") {
  if (!Array.isArray(ids) || ids.length === 0) return query;
  return query.not(column, "in", `(${ids.join(",")})`);
}
