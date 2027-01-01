// #8419 · Teksten ved en stigning på ruteprofilen, ens på Etape-fanen, løbssiden og Planlægning. Pladsen kommer fra
// climbLabels.ts. Kortets baggrund er kontur om bogstaverne, så de kan læses oven på farverne.
import type { ClimbLabelSpot } from "./climbLabels.ts";

export default function ClimbLabel({ spot }: { spot: ClimbLabelSpot }) {
  return (
    <g data-route-label="climb" stroke="var(--bg-card)" strokeWidth={3} paintOrder="stroke" textAnchor={spot.side === "left" ? "end" : "start"}>
      {spot.lines.map((l, i) => (l.kind === "name"
        ? <text key={i} x={spot.x} y={spot.baselines[i]} fontSize={12} fontWeight={700} fill="var(--text-1)" className="font-data">{l.text}</text>
        : <text key={i} x={spot.x} y={spot.baselines[i]} fontSize={11} fontWeight={spot.lines.length === 1 ? 700 : undefined} fill={spot.lines.length === 1 ? "var(--text-1)" : "var(--text-2)"} className="font-data tabular-nums">{l.text}</text>
      ))}
    </g>
  );
}
