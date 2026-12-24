// #9153: en lukket gruppe viser samlet, om der er nyt inde i den, så indbakkens
// tal, ulæst-prikker og udtagelsespåmindelsen ikke forsvinder bag overskriften.
// Samme pille og prik som punkterne selv (ingen ny stil). Flyttet uændret fra
// Layout.jsx (#9465), fordi telefonens menu bruger den samme.

import { formatNavBadgeCount } from "../../lib/navBadges.js";
import { NAV_DOT_TONE_CLASS } from "../../lib/selectionReminder.ts";
import type { GroupSignal } from "../../lib/navOpenGroups.ts";

export default function NavGroupSignal({ signal, label }: { signal: GroupSignal; label?: string }) {
  if (signal.count > 0) {
    // En gul/rød påmindelse inde i gruppen får sin prik ved siden af tallet, så den
    // ikke forsvinder i en almindelig guld-pille.
    return (
      <span className="flex items-center gap-1.5 shrink-0" title={label}>
        {signal.dot && signal.tone !== "none" && <span aria-hidden="true" className={`block w-2 h-2 rounded-full ${NAV_DOT_TONE_CLASS[signal.tone]}`} />}
        <span className="bg-cz-accent text-cz-on-accent text-3xs font-black px-1.5 py-0.5 rounded-full leading-none tabular-nums">
          {formatNavBadgeCount(signal.count)}
        </span>
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  const toneClass = signal.tone === "none" ? "bg-cz-accent" : NAV_DOT_TONE_CLASS[signal.tone];
  return (
    <span className="shrink-0" title={label}>
      <span aria-hidden="true" className={`block w-2 h-2 rounded-full ${toneClass}`} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
