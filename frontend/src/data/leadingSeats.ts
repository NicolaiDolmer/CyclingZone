// #9492: de auktioner, holdet fører, tæller som optagne pladser i "ledige pladser" på Mit hold
// (samme regel som backendens budtjek). auctions er offentligt læsbar (RLS "Public read auctions").
// null = ukendt: så nævnes ledige pladser ikke, i stedet for et forkert tal.
// Mit hold er endnu ikke flyttet til datalaget (#6494); siden kalder funktionen fra sin egen
// indlæsning, og opslaget bor her, så UI-filerne ikke selv slår op (check-data-access.mjs).
import { supabase } from "../lib/supabase.ts";
import { leadingSeatsOf, type LeadingAuction, type LeadingSeats } from "../components/team/squadActionModel.ts";

export async function fetchLeadingSeats(teamId: string): Promise<LeadingSeats | null> {
  try {
    // pagination-safe: et hold kan kun føre så mange auktioner, som klubloftet tillader (CLUB_RIDER_CAP).
    const { data, error } = await supabase
      .from("auctions")
      .select("id, is_youth, reservation_squad")
      .eq("current_bidder_id", teamId)
      .in("status", ["active", "extended"]);
    return error ? null : leadingSeatsOf((data || []) as LeadingAuction[]);
  } catch {
    return null;
  }
}
