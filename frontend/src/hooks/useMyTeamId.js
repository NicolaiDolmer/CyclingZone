import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase.js";
import { registerViewerCache } from "../lib/viewerCacheRegistry.ts";

// #3200 · "Hvilket hold er MIT?" — det eneste MessageManagerButton behøver for
// at kunne skjule sig selv på egne opslag og på sin egen profil.
//
// Modul-cache frem for en context: knappen sidder på flader der renderer den
// mange gange (hvert svar i en forumtråd), og svaret ændrer sig ikke inden for
// en session. Uden cachen ville en tråd med 30 svar lave 30 identiske
// forespørgsler. `inFlight` sikrer at samtidige mounts deler ÉT kald.
let cachedTeamId;
let inFlight = null;
// Generationstæller. `resetMyTeamIdCache` kan rydde `inFlight`, men den kan ikke
// annullere det opslag der allerede er undervejs — og dets success-handler ville
// bagefter skrive den FORRIGE brugers hold ind i cachen igen. Det er præcis den
// fejl rydningen findes for at undgå (CodeRabbit 8/9). Et opslag der blev
// startet i en ældre generation må derfor hverken røre cachen eller state.
let generation = 0;

// CodeRabbit 8/9: cachen overlevede et bruger-skifte. Logger man ud og ind som
// en anden, ville knappen skjule sig på den FORRIGE brugers profil og vise sig
// på ens egen. Cachen ryddes derfor ved kontoskift (registret nedenfor), og
// abonnenterne får besked når den ryddes — et modul-lokalt mikro-store frem for
// en context, af samme grund som cachen selv findes.
const subscribers = new Set();

function notify() {
  for (const fn of subscribers) fn();
}

async function loadMyTeamId() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { userId: null, teamId: null };
  const { data, error } = await supabase
    .from("teams")
    .select("id")
    .eq("user_id", session.user.id)
    .maybeSingle();
  if (error) throw error;
  return { userId: session.user.id, teamId: data?.id ?? null };
}

export function resetMyTeamIdCache() {
  cachedTeamId = undefined;
  inFlight = null;
  generation += 1;
  notify();
}

// #6494: kontoskift meldes af det fælles register (viewerCacheRegistry.ts), ikke af en egen
// auth-lytter. Registret får bruger-id'et synkront fra UserProfileProvider, så et skift ikke kan
// smutte forbi. Registreringen er en ren Set.add og sikker i SSR-/prerender-bundlen.
registerViewerCache(resetMyTeamIdCache);

/**
 * @returns {{ teamId: string|null, resolved: boolean }}
 *   `resolved` er falsk indtil opslaget er kørt. Uden det flag kunne
 *   `teamId === myTeamId` aldrig være sandt i det første render, så knappen
 *   nåede at blive tegnet på ens EGEN profil og forsvinde igen — og et klik i
 *   det vindue ville sende en besked til en selv, som backenden afviser med 400
 *   (CodeRabbit 8/9).
 */
export function useMyTeamId() {
  const [state, setState] = useState(() => ({
    teamId: cachedTeamId ?? null,
    resolved: cachedTeamId !== undefined,
  }));

  useEffect(() => {
    let alive = true;

    function sync() {
      if (!alive) return;
      if (cachedTeamId !== undefined) {
        setState({ teamId: cachedTeamId ?? null, resolved: true });
        return;
      }
      setState({ teamId: null, resolved: false });
      // Kun et LYKKET opslag caches. Et fejlet kald må ikke fryse "du har intet
      // hold" fast for resten af sessionen — så ville knappen dukke op på ens
      // egne opslag, og backenden ville afvise klikket med 400.
      const startedAt = generation;
      inFlight = inFlight || loadMyTeamId().then(
        ({ teamId }) => {
          if (startedAt !== generation) return null;
          cachedTeamId = teamId;
          return teamId;
        },
        () => null,
      );
      const pending = inFlight;
      pending.then((id) => {
        if (pending === inFlight) inFlight = null;
        // Et svar fra før et bruger-skifte hører til en anden bruger; den nye
        // generations egen `sync()` har allerede sat et nyt opslag i gang.
        if (!alive || startedAt !== generation) return;
        setState({ teamId: id ?? null, resolved: cachedTeamId !== undefined });
      });
    }

    subscribers.add(sync);
    sync();
    return () => {
      alive = false;
      subscribers.delete(sync);
    };
  }, []);

  return state;
}
