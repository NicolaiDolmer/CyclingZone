import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { useTranslation } from "react-i18next";
import { PageLoader } from "../../components/ui";
import BoardPausedPage from "../../components/board/BoardPausedPage";
import { TEAM_PAUSED } from "../../lib/boardReadError";
import { fetchBoardMeeting, fetchBoardRoom } from "./meetingApi";
import AnnualMeetingPage from "./AnnualMeetingPage";

// #4557 (S-M2c) · Rute-vagt for /board/meeting (spec §4.7): adgang KUN naar
// GET /board/meeting svarer { available: true }, ellers redirect til /board
// (kill-switch/legacy-sikker fallback, samme moenster som BoardroomRoute).
export default function AnnualMeetingRoute() {
  const { t } = useTranslation("board");
  const [status, setStatus] = useState("loading"); // "loading" | "ready" | "unavailable" | "paused"
  const [meeting, setMeeting] = useState(null);
  const [confidenceValue, setConfidenceValue] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const meetingData = await fetchBoardMeeting({ includePaused: true });
      if (cancelled) return;
      if (meetingData?.errorCode === TEAM_PAUSED) {
        setStatus("paused");
        return;
      }
      if (!meetingData?.available || !meetingData.mandate) {
        setStatus("unavailable");
        return;
      }

      const roomData = await fetchBoardRoom();
      if (cancelled) return;
      if (roomData?.errorCode === TEAM_PAUSED) {
        setStatus("paused");
        return;
      }
      setMeeting(meetingData);
      setConfidenceValue(roomData?.confidence?.value ?? null);
      setStatus("ready");
    }

    load();
    return () => { cancelled = true; };
  }, []);

  if (status === "loading") return <PageLoader label={t("boardroom.meeting.route.loading")} />;
  // The full-bleed meeting route supplies its own page padding.
  if (status === "paused") return (
    <div className="px-4 pt-4 pb-24 md:px-8 md:pt-7 md:pb-16">
      <BoardPausedPage />
    </div>
  );
  if (status === "unavailable") return <Navigate to="/board" replace />;
  return <AnnualMeetingPage initialMeeting={meeting} confidenceValue={confidenceValue} />;
}
