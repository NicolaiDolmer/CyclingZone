import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { supabase } from "../../lib/supabase";
import { PageHeader, Section, SectionStack, Skeleton, SkeletonLines } from "../../components/ui";
import BoardPausedPage from "../../components/board/BoardPausedPage";
import { isTeamPausedResponse } from "../../lib/boardReadError";
import BoardroomPage from "./BoardroomPage";

const API = import.meta.env.VITE_API_URL;

// #4557 (S-M2b) · Tynd flag-wrapper for /board (App.jsx). ÉT let kald til
// GET /api/board/room afgør retningen:
//   enabled: true  → BoardroomPage, fodret med den payload wrapperen ALLEREDE
//                     har hentet (ingen dobbelt-fetch af /api/board/room).
//   team_paused    → BoardPausedPage, uden kald til fallback.
//   enabled: false / fejl / netvaerksfejl → den eksisterende BoardPage
//                     uaendret (kill-switch = sikker fallback til legacy,
//                     ikke en fejlflade — BoardPage laver derefter sit eget
//                     normale /api/board/status-kald, som den altid har gjort).
// `LegacyBoardPage` gives ind som prop fra App.jsx's eksisterende lazy-import,
// saa BoardPage kun defineres ét sted (ingen duplikeret lazy-split).
export default function BoardroomRoute({ LegacyBoardPage }) {
  const { t } = useTranslation("board");
  const [status, setStatus] = useState("loading"); // "loading" | "boardroom" | "legacy" | "paused"
  const [roomData, setRoomData] = useState(null);

  // #4557 (overblik + faner) · Samme kald bruges baade til foerste load og til
  // `onReload` efter en handling paa siden (accepteret bonustilbud, valgt DNA).
  // Ét sted der taler med /api/board/room, saa payloaden aldrig kan komme fra
  // to forskellige stier. En fejlet GENhentning maa ALDRIG smide manageren over
  // paa legacy-siden midt i en session — derfor `isReload`-grenen.
  const loadRoom = useCallback(async ({ isReload = false } = {}) => {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) { if (!isReload) setStatus("legacy"); return; }

    let res;
    try {
      res = await fetch(`${API}/api/board/room`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (e) {
      console.error("Boardroom flag check failed:", e);
      if (!isReload) setStatus("legacy");
      return;
    }

    if (await isTeamPausedResponse(res)) {
      setStatus("paused");
      return;
    }
    if (!res.ok) { if (!isReload) setStatus("legacy"); return; }

    const data = await res.json().catch(() => null);
    if (data?.enabled) {
      setRoomData(data);
      setStatus("boardroom");
    } else if (!isReload) {
      setStatus("legacy");
    }
  }, []);

  useEffect(() => { loadRoom(); }, [loadRoom]);

  if (status === "loading") return <BoardroomSkeleton title={t("boardroom.header.title")} label={t("boardroom.route.loading")} />;
  if (status === "paused") return <BoardPausedPage />;
  if (status === "boardroom") return <BoardroomPage data={roomData} onReload={() => loadRoom({ isReload: true })} />;
  return <LegacyBoardPage />;
}

// #7928 (F17, ejer 4/12) · Siden var blank med en spinner i 3-7 sekunder.
// Nu staar sidehovedet og kortenes rammer straks, med stille skeletlinjer
// (PAGE_TEMPLATES: skelet, aldrig spinner). Samme T1-bredde som BoardroomPage.
function BoardroomSkeleton({ title, label }) {
  return (
    <div data-testid="boardroom-skeleton" className="max-w-4xl mx-auto" role="status" aria-busy="true" aria-label={label}>
      <PageHeader title={title} />
      <div aria-hidden="true" className="mb-4 flex gap-5 border-b border-cz-border pb-2.5">
        {["w-16", "w-24", "w-14", "w-20"].map((w) => (
          <Skeleton key={w} className={`h-3 ${w}`} />
        ))}
      </div>
      <SectionStack>
        <Section><SkeletonLines lines={3} /></Section>
        <Section><SkeletonLines lines={4} /></Section>
      </SectionStack>
    </div>
  );
}
