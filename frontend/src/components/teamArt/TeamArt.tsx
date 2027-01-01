// #5115: a team's wordmark, letter mark, jersey and glasses as SVG, drawn from its Livery
// (lib/teamIdentity.ts). The shapes are the design the owner approved on 22/12. Every drawing is
// decoration next to the team's name in text, so all are hidden from screen readers.
import { useId, type ReactNode } from "react";
import {
  colorContrast, KIT_ORDERS, LENSES, splitTeamName, TEAM_COLORS, type Livery, type TeamColor,
} from "../../lib/teamIdentity.ts";
import { TEXT_STYLES, textBox, union, useArtText, type Box, type TextStyle, type TextStyleName } from "./artText.ts";

type Piece = { node: ReactNode; box: Box };
export type KitSponsors = { chest: string | null; sleeve: string | null };

const hex = (color: TeamColor) => TEAM_COLORS[color];
const best = (on: TeamColor): TeamColor => (colorContrast("white", on) > colorContrast("black", on) ? "white" : "black");
/** The main colour on top of the accent, or white/black where the two are too close to read. */
const onAccent = (livery: Livery) => (colorContrast(livery.main, livery.accent) >= 3 ? livery.main : best(livery.accent));
const viewBox = (b: Box) => `${b[0]} ${b[1]} ${b[2] - b[0]} ${b[3] - b[1]}`;
const useDrawingId = () => `ta${useId().replace(/\W/g, "")}`;

function letters(text: string, name: TextStyleName, size: number, fill: string, x = 0, y = 0, outline?: string): Piece {
  const style: TextStyle = TEXT_STYLES[name];
  const edge = outline ? { stroke: outline, strokeWidth: 16, strokeLinejoin: "round" as const, paintOrder: "stroke" } : {};
  return {
    node: (
      <text
        transform={`translate(${x} ${y}) skewX(${style.skew})`} fontFamily={`"${style.family}"`} fontWeight={style.weight}
        fontSize={size} letterSpacing={style.spacing * size} wordSpacing={(style.wordSpacing ?? 0) * size} fill={fill} {...edge}
      >
        {text}
      </text>
    ),
    box: textBox(text, name, size, x, y),
  };
}

/** Three thin cuts across the letters. */
function sliced({ node, box }: Piece, id: string): Piece {
  const height = box[3] - box[1];
  const frame = { x: box[0] - 9, y: box[1] - 9, width: box[2] - box[0] + 18, height: height + 18 };
  return {
    box,
    node: (
      <>
        <mask id={id} maskUnits="userSpaceOnUse" {...frame}>
          <rect {...frame} fill="white" />
          {[0.3, 0.52, 0.74].map((at) => (
            <rect key={at} x={frame.x} width={frame.width} y={box[1] + height * at} height={height * 0.055} fill="black" />
          ))}
        </mask>
        <g mask={`url(#${id})`}>{node}</g>
      </>
    ),
  };
}

function wordmark(livery: Livery, teamName: string, id: string): Piece {
  const [first, rest] = splitTeamName(teamName);
  const [name, accent] = [hex(livery.name), hex(livery.accent)];
  const big = first.toUpperCase();
  const small = rest.toUpperCase();

  const withSmall = (main: Piece, fill: string): Piece => {
    if (!small) return main;
    const natural = textBox(small, "wide", 26);
    const size = 26 * Math.min(1, (main.box[2] - main.box[0]) / (natural[2] - natural[0]));
    const at = textBox(small, "wide", size);
    const line = letters(small, "wide", size, fill, main.box[0] - at[0], main.box[3] + 13 - at[1]);
    return { node: <>{main.node}{line.node}</>, box: union(main.box, line.box) };
  };
  const twoColours = (a: string, b: string, gap: number): Piece => {
    const left = letters(a, "narrow", 120, name);
    const right = letters(b, "narrow", 120, accent, left.box[2] + gap);
    return { node: <>{left.node}{right.node}</>, box: union(left.box, right.box) };
  };

  switch (livery.wordmark) {
    case "italic": {
      const m = letters(big, "italic", 100, name);
      const width = (m.box[2] - m.box[0]) * 0.6;
      const [x, y] = [m.box[0] - 3, m.box[3] + 11];
      return withSmall({
        node: <>{m.node}<path fill={accent} d={`M${x} ${y}h${width}l-3 12h${-width}Z`} /></>,
        box: union(m.box, [x - 3, y, x + width, y + 12]),
      }, name);
    }
    case "lowercase": {
      const m = letters(first.toLowerCase(), "lower", 100, name);
      if (!rest) return m;
      const r = letters(rest.toLowerCase(), "lowerLight", 100, accent, m.box[2] + 8);
      return { node: <>{m.node}{r.node}</>, box: union(m.box, r.box) };
    }
    case "wide": return withSmall(letters(big, "wide", 84, name), accent);
    case "narrow": return withSmall(letters(big, "narrow", 120, name), accent);
    case "stripes": {
      const m = letters(big, "narrowItalic", 120, name);
      const [l, , r, b] = m.box;
      return withSmall({
        node: <>{m.node}{[accent, name].map((color, i) => (
          <path key={i} fill={color} d={`M${l - 3 - i * 3} ${b + 10 + i * 14}H${r - 22 - i * 3}l-2 9H${l - 5 - i * 3}Z`} />
        ))}</>,
        box: union(m.box, [l - 9, b, r, b + 33]),
      }, name);
    }
    case "cut": return withSmall(sliced(letters(big, "italic", 110, name), id), accent);
    case "box": {
      const m = letters(big, "italic", 100, hex(onAccent(livery)));
      const [l, t, r, b] = [m.box[0] - 34, m.box[1] - 20, m.box[2] + 30, m.box[3] + 20];
      return withSmall({
        node: <><path fill={accent} d={`M${l + 20} ${t}H${r}l-24 ${b - t}H${l - 4}Z`} />{m.node}</>,
        box: [l - 4, t, r, b],
      }, name);
    }
    case "two_colour": {
      const words = big.split(" ");
      if (words.length > 1) {
        const half = Math.ceil(words.length / 2);
        return withSmall(twoColours(words.slice(0, half).join(" "), words.slice(half).join(" "), 9), name);
      }
      const chars = [...big];
      const half = Math.ceil(chars.length / 2);
      return chars.length > 1
        ? withSmall(twoColours(chars.slice(0, half).join(""), chars.slice(half).join(""), 4), name)
        : withSmall(letters(big, "narrow", 120, name), name);
    }
  }
}

/** The team's name in its own style. Fills its parent; `align` says where it sits when the shape differs. */
export function TeamWordmark({ livery, name, align = "left", className }: {
  livery: Livery; name: string; align?: "left" | "center"; className?: string;
}) {
  const id = useDrawingId();
  if (!useArtText(name)) return null;
  const { node, box } = wordmark(livery, name, id);
  return (
    <svg className={className} viewBox={viewBox(box)} preserveAspectRatio={`${align === "left" ? "xMin" : "xMid"}YMid meet`} aria-hidden="true">
      {node}
    </svg>
  );
}

function letterMark(livery: Livery, text: string, id: string): Piece & { background: TeamColor; inset: number } {
  const [name, accent] = [hex(livery.name), hex(livery.accent)];
  const plain = { background: livery.main, inset: 17 };
  switch (livery.mark) {
    case "plain": return { ...letters(text, "heavy", 100, name), ...plain };
    case "split": {
      const m = letters(text, "heavy", 100, name);
      const [l, t, r, b] = m.box;
      return {
        ...plain,
        box: m.box,
        node: (
          <>
            <clipPath id={`${id}a`}><path d={`M${l - 9} ${t - 9}H${r + 5}L${l - 9} ${b + 3}Z`} /></clipPath>
            <clipPath id={`${id}b`}><path d={`M${r + 9} ${t - 1}V${b + 9}H${l - 3}Z`} /></clipPath>
            <g clipPath={`url(#${id}a)`}>{m.node}</g>
            <g clipPath={`url(#${id}b)`}>{letters(text, "heavy", 100, accent).node}</g>
          </>
        ),
      };
    }
    case "cut": return { ...sliced(letters(text, "italic", 100, name), id), ...plain };
    case "speed": {
      const m = letters(text, "italic", 100, name);
      const [x, y] = [m.box[0] - 6, m.box[3]];
      return {
        background: livery.main,
        inset: 13,
        box: union(m.box, [x - 34, y - 46, x, y]),
        node: <>{m.node}{[0, 1, 2].map((i) => (
          <path key={i} fill={accent} d={`M${x - i * 4} ${y - 46 + i * 18}h${-26 + i * 5}l-3 10h${26 - i * 5}Z`} />
        ))}</>,
      };
    }
    case "narrow": {
      const [head, ...tail] = [...text];
      const m = letters(head, "narrow", 120, name);
      if (!tail.length) return { ...m, ...plain };
      const r = letters(tail.join(""), "narrow", 120, accent, m.box[2] + 5);
      return { ...plain, node: <>{m.node}{r.node}</>, box: union(m.box, r.box) };
    }
    case "line": {
      const m = letters(text, "italic", 100, name);
      const [l, , r, b] = m.box;
      const y = b + 12;
      return {
        ...plain,
        node: <>{m.node}<path fill={accent} d={`M${l - 2} ${y}H${r - 14}l-4 14H${l - 6}Z`} /></>,
        box: union(m.box, [l - 6, y, r - 14, y + 14]),
      };
    }
    case "ring": {
      const m = letters(text, "heavy", 100, name);
      const [l, t, r, b] = m.box;
      const [x, y, radius] = [(l + r) / 2, (t + b) / 2, Math.hypot(r - l, b - t) / 2 + 13];
      return {
        background: livery.main,
        inset: 8,
        node: <>{m.node}<circle cx={x} cy={y} r={radius} fill="none" stroke={accent} strokeWidth={radius * 0.12} /></>,
        box: [x - radius * 1.06, y - radius * 1.06, x + radius * 1.06, y + radius * 1.06],
      };
    }
    case "field": return { ...letters(text, "heavy", 100, hex(onAccent(livery))), background: livery.accent, inset: 17 };
  }
}

/** The square mark with 1-3 letters, for lists. Set its size with `className`. */
export function TeamMark({ livery, className = "" }: { livery: Livery & { letters: string }; className?: string }) {
  const id = useDrawingId();
  const drawn = useArtText(livery.letters);
  const mark = drawn ? letterMark(livery, livery.letters.toUpperCase(), id) : null;
  const background = hex(mark?.background ?? (livery.mark === "field" ? livery.accent : livery.main));
  return (
    <span className={`block flex-none overflow-hidden rounded-[20%] border border-cz-border ${className}`} style={{ background }}>
      <svg className="block h-full w-full" viewBox="0 0 100 100" aria-hidden="true">
        {mark && (
          <svg x={mark.inset} y={mark.inset} width={100 - 2 * mark.inset} height={100 - 2 * mark.inset} viewBox={viewBox(mark.box)}>
            {mark.node}
          </svg>
        )}
      </svg>
    </span>
  );
}

const JERSEY = "M34 4 6 20 14 44 27 38V88H73V38L86 44 94 20 66 4Q50 18 34 4Z";
const KIT_SHAPES: Record<Livery["kit"], string> = {
  plain: "",
  chest_band: "M0 38H100V54H0Z",
  shoulder_band: "M0 0H100V32L50 40 0 32Z",
  diagonal: "M26 0H48L76 90H52Z",
  halves: "M50 0H100V100H50Z",
  contrast_sleeves: "M0 0H31L27 46H0ZM100 0H69L73 46H100Z",
};

/** The colours a sponsor's name stands on. The chest text sits below the chest band and the shoulders. */
function coloursUnder(livery: Livery, place: "chest" | "left" | "right"): TeamColor[] {
  const [base, pattern] = KIT_ORDERS[livery.kit_order].map((part) => livery[part]);
  if (place === "chest") return livery.kit === "diagonal" || livery.kit === "halves" ? [base, pattern] : [base];
  if (livery.kit === "contrast_sleeves" || livery.kit === "shoulder_band") return [pattern];
  return [place === "right" && livery.kit === "halves" ? pattern : base];
}

/** The name colour when it can be read, else white or black, else the best there is. */
function sponsorColour(livery: Livery, under: TeamColor[]): { color: TeamColor; contrast: number } {
  const options = [livery.name, "white" as const, "black" as const].map((color) => ({
    color, contrast: Math.min(...under.map((c) => colorContrast(color, c))),
  }));
  return options.find((o) => o.contrast >= 3.5) ?? options.sort((a, b) => b.contrast - a.contrast)[0];
}

function fitted(text: string, [x, y]: [number, number], [width, height]: [number, number], fill: TeamColor, { outline, turn = 0 }: { outline?: string; turn?: number } = {}) {
  const { node, box } = letters(text, "sponsor", 100, hex(fill), 0, 0, outline);
  const scale = Math.min(width / (box[2] - box[0]), height / (box[3] - box[1]));
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${scale}) translate(${-(box[0] + box[2]) / 2} ${-(box[1] + box[3]) / 2})`}>
      {node}
    </g>
  );
}

function ChestSponsor({ livery, name }: { livery: Livery; name: string }) {
  const [first, ...more] = name.toUpperCase().trim().split(/\s+/);
  const rest = more.join(" ");
  const under = coloursUnder(livery, "chest");
  const pick = sponsorColour(livery, under);
  // On two colours no single text colour may be readable: then the team's own pair, name with a main edge.
  const edged = pick.contrast < 3.5 || (under.length > 1 && colorContrast(livery.name, under[1]) < 3.5);
  const [color, outline] = edged ? [livery.name, hex(livery.main)] : [pick.color, undefined];
  return (
    <>
      {fitted(first, [50, rest ? 63 : 65.5], [40, 7.4], color, { outline })}
      {rest && fitted(rest, [50, 70.6], [32, 3.6], color, { outline })}
    </>
  );
}

function SleeveSponsors({ livery, name }: { livery: Livery; name: string }) {
  const word = name.toUpperCase().trim().split(/\s+/)[0];
  return (["left", "right"] as const).map((side) => {
    const [x, turn] = side === "left" ? [19.6, -37] : [80.4, 37];
    return <g key={side}>{fitted(word, [x, 25.2], [16.5, 5], sponsorColour(livery, coloursUnder(livery, side)).color, { turn })}</g>;
  });
}

/** The jersey from the front. Give `sponsors` only from 64 px and up; below that the names are noise. */
export function TeamJersey({ livery, sponsors, className }: { livery: Livery; sponsors?: KitSponsors | null; className?: string }) {
  const id = useDrawingId();
  const names = `${sponsors?.chest ?? ""}${sponsors?.sleeve ?? ""}`;
  const canWrite = useArtText(names) && names !== "";
  const [base, pattern, collar] = KIT_ORDERS[livery.kit_order].map((part) => hex(livery[part]));
  return (
    <svg className={className} viewBox="4 1 92 89" aria-hidden="true">
      <clipPath id={id}><path d={JERSEY} /></clipPath>
      <g clipPath={`url(#${id})`}>
        <path fill={base} d="M0 0H100V92H0Z" />
        {KIT_SHAPES[livery.kit] && <path fill={pattern} d={KIT_SHAPES[livery.kit]} />}
        <path d="M34 4Q50 18 66 4" fill="none" stroke={collar} strokeWidth="5" />
        {canWrite && sponsors?.chest && <ChestSponsor livery={livery} name={sponsors.chest} />}
        {canWrite && sponsors?.sleeve && <SleeveSponsors livery={livery} name={sponsors.sleeve} />}
      </g>
      <path d={JERSEY} fill="none" stroke="var(--text-3)" strokeWidth=".9" />
    </svg>
  );
}

// One half of each lens in a 120 x 50 drawing; the other half is the mirror image.
const LENS_SHAPES: Record<Livery["glasses"], string> = {
  shield: "M60 9C45 7 24 7 10 11 7 20 9 33 18 40 28 46 43 45 50 38 54 33 57 30 60 30",
  full_frame: "M54 13C42 9 22 9 11 13 8 22 11 34 20 39 31 43 45 41 50 32 53 26 54 19 54 13Z",
  half_frame: "M55 12C42 8 22 8 10 12 9 24 14 35 25 38 38 40 49 34 53 24 54 20 55 16 55 12Z",
};
const FRAME_LINES: Record<Livery["glasses"], [line: string, width: number][]> = {
  shield: [["M60 9C45 7 24 7 10 11", 5], ["M51 38C54 33 57 31 60 31", 4]],
  full_frame: [[LENS_SHAPES.full_frame, 5], ["M53 17Q57 13 60 13", 5]],
  half_frame: [["M58 14C43 6 22 6 7 11", 5.5]],
};
const MIRROR = "matrix(-1 0 0 1 120 0)";
const TEMPLE = "M11 10 3 13 2 19 10 19Z";

/** The team's glasses. The frame follows the accent colour. */
export function TeamGlasses({ livery, className }: { livery: Pick<Livery, "accent" | "glasses" | "lens">; className?: string }) {
  const id = useDrawingId();
  const [lens, shine] = LENSES[livery.lens];
  const shape = LENS_SHAPES[livery.glasses];
  const frame = hex(livery.accent);
  const half = (
    <>
      <path d={shape} fill="none" stroke="var(--text-3)" strokeWidth=".8" />
      {/* The thin edge first, wider than the frame itself, so a white or black frame shows on any page. */}
      <path d={TEMPLE} fill="var(--text-3)" stroke="var(--text-3)" strokeWidth=".9" />
      {FRAME_LINES[livery.glasses].map(([d, width]) => (
        <path key={d} d={d} fill="none" stroke="var(--text-3)" strokeWidth={width + 0.9} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      <path d={TEMPLE} fill={frame} />
      {FRAME_LINES[livery.glasses].map(([d, width]) => (
        <path key={d} d={d} fill="none" stroke={frame} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </>
  );
  return (
    <svg className={className} viewBox="0 3 120 44" aria-hidden="true">
      <clipPath id={id}><path d={shape} /><path d={shape} transform={MIRROR} /></clipPath>
      <g clipPath={`url(#${id})`}>
        <path fill={lens} d="M0 0H120V50H0Z" />
        <path fill={shine} opacity=".75" d="M20 0H36L18 50H2ZM80 0H88L70 50H62Z" />
      </g>
      {half}
      <g transform={MIRROR}>{half}</g>
    </svg>
  );
}
