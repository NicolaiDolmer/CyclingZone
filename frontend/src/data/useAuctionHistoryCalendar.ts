import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { auctionPeriods, type Period } from "../lib/auctionHistoryPeriod.ts";
import { pickReferenceSeasonNumber } from "../lib/seasonReference.js";

export function useAuctionHistoryCalendar(retry: number) {
  const [calendar, setCalendar] = useState<{ current: number; periods: Period[] } | null>(null);
  const [calendarError, setCalendarError] = useState(false);

  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const mine = ++generation;
      const { data, error } = await supabase.from("seasons")
        .select("number, status, start_date, end_date").gt("number", 0).order("number");
      if (mine !== generation) return;
      const reference = pickReferenceSeasonNumber(data);
      const periods = auctionPeriods(data ?? []);
      if (error || reference == null || !periods.some(p => p.number === reference)) {
        setCalendarError(true);
        return;
      }
      setCalendarError(false);
      setCalendar(previous => previous?.current === reference &&
        JSON.stringify(previous.periods) === JSON.stringify(periods)
        ? previous : { current: reference, periods });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => { generation++; window.removeEventListener("focus", refresh); };
  }, [retry]);
  return { calendar, calendarError, setCalendarError };
}
