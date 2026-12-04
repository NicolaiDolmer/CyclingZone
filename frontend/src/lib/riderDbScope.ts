// #9118: rytterdatabasen viser admin det samme som en spiller.
//
// RLS-politikken "Public read riders" skjuler tilbudte, endnu ikke hentede
// akademi-kandidater (offered_intake_rider_ids(), #1743/#6341) for alle UNDTAGEN
// admin. Admin beholder den ekstra adgang på admin-siderne, men i rytter-
// databasen skal admin se spillerens liste. Derfor henter siden mængden for
// admin og udelukker den i forespørgslen. Spillere rører aldrig modulet: rollen
// kommer fra den delte brugerprofil, og RLS skjuler allerede rækkerne for dem.
//
// Loftet: id'erne sendes som `id=not.in.(...)` i URL'en. postgrest-js koder
// komma og parenteser (%2C, %28, %29), så hvert id koster ca. 39 tegn. Med
// sidens fulde select og 100 id'er er grund-URL'en ca. 4,6 KB. Navnesøgningen
// er dyr (accent-klasser, ca. 1,1 KB for to ord), så loftet er sat, så et fuldt
// navn plus nation, type og evne-intervaller stadig holder sig under 8 KB
// (postgrest-js advarer selv over 8000). Låst i riderDbScope.test.ts.
// Mængden har været ~1,6k (8/10), så over loftet springer siden
// udelukkelsen over og viser admin en note i stedet for at knække forespørgslen.
// En server-side løsning er opfølgeren, hvis tallet nærmer sig loftet.
//
// Rent modul (ingen JSX eller Vite-env), så node --test kan importere det.

export const HIDDEN_RIDER_ID_CAP = 100;

export type HiddenRiderScope = {
  /** Id'er der udelukkes i forespørgslen. Tom ved fejl eller over loftet. */
  ids: string[];
  /** True når mængden er større end loftet, så admin ser kandidaterne. */
  overCap: boolean;
};

export const EMPTY_HIDDEN_RIDER_SCOPE: HiddenRiderScope = Object.freeze({ ids: [], overCap: false }) as HiddenRiderScope;

// Minimal form af supabase-klienten, så modulet kan testes med en fake.
// Bevidst løs: den genererede klients rpc() er generisk over skemaet.
type SupabaseLike = { rpc: (...args: any[]) => any };
type NotFilterable<Q> = { not: (column: string, operator: string, value: string) => Q };

export function isAdminProfile(profile: { role?: string | null } | null | undefined): boolean {
  return profile?.role === "admin";
}

/**
 * Henter højst loftet + 1 id (ét kald, langt under PostgREST' 1000-loft), så
 * siden ved om mængden er over loftet. Fejler opslaget, returneres en tom
 * mængde: admin ser så den gamle visning, og siden bliver aldrig tom.
 */
export async function loadAdminHiddenRiderScope(supabase: SupabaseLike, cap = HIDDEN_RIDER_ID_CAP): Promise<HiddenRiderScope> {
  try {
    const { data, error } = await supabase.rpc("offered_intake_rider_ids").range(0, cap);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const ids = rows
      .map((row: unknown) => (typeof row === "string" ? row : (row as { offered_intake_rider_ids?: unknown } | null)?.offered_intake_rider_ids))
      .filter((id: unknown): id is string => typeof id === "string" && id.length > 0);
    if (ids.length > cap) return { ids: [], overCap: true };
    return { ids, overCap: false };
  } catch (err) {
    console.error("load hidden rider ids failed:", err instanceof Error ? err.message : err);
    return EMPTY_HIDDEN_RIDER_SCOPE;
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
