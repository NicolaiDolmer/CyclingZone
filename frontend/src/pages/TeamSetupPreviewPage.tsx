import { useEffect, useState } from "react";
import TeamSetupScreen from "../components/TeamSetupScreen.tsx";
import { deriveTeamSetupSteps, type TeamSetupProgress } from "../lib/teamSetupProgress.ts";

// Forhåndsvisning af klar-skærmen (#8940, kun dev + Vercel-previews). Skærmen
// vises ellers kun lige efter en ny tilmelding. Trinnene følger den målte
// tidslinje fra testkontoen 30/11 (hold 0 s, 12 ryttere 4 s, sponsor 6 s, færdig
// 12 s). ?step=0..3 fryser et trin til skærmbilleder.
const TIMELINE: { at: number; progress: TeamSetupProgress }[] = [
  { at: 0, progress: { team: null, riderCount: 0, hasSponsor: false } },
  { at: 1_000, progress: { team: { id: "t", starter_squad_allocated_at: null }, riderCount: 0, hasSponsor: false } },
  { at: 4_000, progress: { team: { id: "t", starter_squad_allocated_at: "x" }, riderCount: 12, hasSponsor: false } },
  { at: 6_000, progress: { team: { id: "t", starter_squad_allocated_at: "x" }, riderCount: 12, hasSponsor: true } },
];

export default function TeamSetupPreviewPage() {
  const frozen = new URLSearchParams(window.location.search).get("step");
  const [index, setIndex] = useState(frozen != null ? Math.min(Math.max(Number(frozen) || 0, 0), TIMELINE.length - 1) : 0);

  useEffect(() => {
    if (frozen != null) return undefined;
    const timers = TIMELINE.map((entry, i) => setTimeout(() => setIndex(i), entry.at));
    return () => timers.forEach(clearTimeout);
  }, [frozen]);

  return <TeamSetupScreen teamName="Testhold" steps={deriveTeamSetupSteps(TIMELINE[index].progress)} />;
}
