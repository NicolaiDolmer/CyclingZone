import { useEffect, useState } from "react";

/** Uret på enheden i ms, opdateret hvert minut, til tekster som "i dag" og "i gang". */
export default function useMinuteNow(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return nowMs;
}
