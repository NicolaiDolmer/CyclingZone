// Ejer 30/11: samme to spørgsmål, stillet på samme måde, på idéer og på planen.
import { useTranslation } from "react-i18next";
import type { RoadmapItem, RoadmapVote } from "../../lib/roadmapModel.ts";
import { isDontKnow, isValidScore } from "../../lib/roadmapVoting.js";
import ScoreScale, { DontKnowButton } from "./ScoreScale.tsx";
import { SaveNote } from "./RoadmapRows.tsx";
import type { SaveState } from "./roadmapFormat.ts";

export interface VoteDraft { idea: number | null; importance: number | null }

export interface VoteControlsProps {
  item: RoadmapItem;
  draft: VoteDraft | undefined;
  vote: RoadmapVote | undefined;
  state: SaveState | undefined;
  onScore: (item: RoadmapItem, axis: "idea" | "importance", value: number) => void;
  onDontKnow: (item: RoadmapItem) => void;
}

export default function VoteControls({ item, draft = { idea: null, importance: null }, vote, state, onScore, onDontKnow }: VoteControlsProps) {
  const { t } = useTranslation("roadmap");
  // Trin 2 folder ud, når "Good idea?" er besvaret (også fra en gemt stemme).
  const showImportance = isValidScore(draft.idea) || isValidScore(draft.importance);
  return (
    <div className="flex flex-col gap-1.5">
      <ScoreScale label={t("voting.idea")} value={draft.idea} disabled={state === "saving"} onSelect={(n) => onScore(item, "idea", n)} />
      {showImportance && (
        <ScoreScale label={t("voting.importance")} value={draft.importance} disabled={state === "saving"} onSelect={(n) => onScore(item, "importance", n)} />
      )}
      {/* Et valgt tal er en ny stemme på vej, så knappen slukker straks. */}
      <DontKnowButton label={t("voting.dontKnow")} pressed={!showImportance && isDontKnow(vote)} disabled={state === "saving"} onSelect={() => onDontKnow(item)} />
      <SaveNote state={state} savedLabel={t("voting.saved")} errorLabel={t("voting.error")} />
    </div>
  );
}
