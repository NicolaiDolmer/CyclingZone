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
// Minimal form af supabase-klienten, så modulet kan testes med en fake.
// Bevidst løs: den genererede klients rpc()/from() er generiske over skemaet.
type SupabaseLike = {
  from: (...args: any[]) => any;
  rpc: (...args: any[]) => any;
};
type NotFilterable<Q> = { not: (column: string, operator: string, value: string) => Q };

export async function loadPlayerHiddenRiderIds(supabase: SupabaseLike, userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  try {
    const { data: me, error: roleError } = await supabase
      .from("users").select("role").eq("id", userId).maybeSingle();
    if (roleError) throw roleError;
    if (me?.role !== "admin") return [];
    const { data, error } = await supabase.rpc("offered_intake_rider_ids");
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    return rows
      .map((row: unknown) => (typeof row === "string" ? row : (row as { offered_intake_rider_ids?: unknown } | null)?.offered_intake_rider_ids))
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0);
  } catch (err) {
    console.error("load hidden rider ids failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

/**
 * Udelukker id'erne fra en PostgREST-forespørgsel. `column` er "id" eller
 * "riders.id" når riders er embedded (evne-sorteringen).
 */
export function excludeRiderIds<Q extends NotFilterable<Q>>(query: Q, ids: readonly string[] | null | undefined, column = "id"): Q {
  if (!Array.isArray(ids) || ids.length === 0) return query;
  return query.not(column, "in", `(${ids.join(",")})`);
}
