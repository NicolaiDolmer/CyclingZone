import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

// #8389 / #9392: siden viser det sidst sete, mens det friske hentes. Skærmlæsere får det at vide med
// det samme. Øjet får kun en lille markering, hvis det trækker ud, og den flytter intet på siden.
/** Så længe må det friske svar være undervejs, før det kan ses. */
export const SLOW_REFRESH_MS = 1_000;

export default function RefreshStatus({ waiting, label }: { waiting: boolean; label: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_REFRESH_MS);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [waiting]);
  // Mærket tegnes i body: en side med egen animation ville ellers flytte det væk fra skærmens bund.
  return (
    <>
      <div role="status" className="sr-only">{waiting && label}</div>
      {waiting && slow && createPortal(
        <div aria-hidden="true" data-testid="refresh-slow" className="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 flex justify-center lg:bottom-6">
          <span className="flex h-8 items-center gap-2 rounded-cz border border-cz-border bg-cz-card px-3 text-xs text-cz-2">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cz-border border-t-cz-accent" />
            {label}
          </span>
        </div>, document.body)}
    </>
  );
}
