// #5115: the letters in a team's drawings, with their real ink edges, so every drawing can be centred
// and scaled exactly. Only typefaces the game already loads.
import { useSyncExternalStore } from "react";

/** left, top, right, bottom */
export type Box = readonly [number, number, number, number];
export type TextStyle = { family: string; weight: number; spacing: number; skew: number; wordSpacing?: number };

export const TEXT_STYLES = {
  italic: { family: "Inter Tight", weight: 900, spacing: -0.035, skew: -13, wordSpacing: 0.1 },
  lower: { family: "DM Sans", weight: 900, spacing: -0.05, skew: 0 },
  lowerLight: { family: "DM Sans", weight: 500, spacing: -0.03, skew: 0 },
  wide: { family: "Inter Tight", weight: 600, spacing: 0.2, skew: 0 },
  narrow: { family: "Bebas Neue", weight: 400, spacing: 0.01, skew: 0 },
  narrowItalic: { family: "Bebas Neue", weight: 400, spacing: 0.01, skew: -12 },
  heavy: { family: "Inter Tight", weight: 900, spacing: -0.04, skew: 0 },
  sponsor: { family: "Inter Tight", weight: 900, spacing: -0.02, skew: 0 },
} as const satisfies Record<string, TextStyle>;
export type TextStyleName = keyof typeof TEXT_STYLES;

const font = ({ family, weight }: TextStyle, size: number) => `${weight} ${size}px "${family}"`;

let context: CanvasRenderingContext2D | null | undefined;
const measured = new Map<string, Box>();

/** Ink edges at size 100 with the baseline at 0,0. */
function inkBox(text: string, name: TextStyleName): Box {
  const key = `${name}|${text}`;
  const known = measured.get(key);
  if (known) return known;
  const style: TextStyle = TEXT_STYLES[name];
  context ??= document.createElement("canvas").getContext("2d");
  let edges = { left: 0, right: text.length * 60, up: 72, down: 0 };
  if (context) {
    context.font = font(style, 100);
    const m = context.measureText(text);
    edges = { left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent };
  }
  // Letter spacing is added here: Safari's canvas cannot do it.
  const extra = 100 * (([...text].length - 1) * style.spacing + (text.split(" ").length - 1) * (style.wordSpacing ?? 0));
  const lean = Math.tan((-style.skew * Math.PI) / 180);
  const box: Box = [-edges.left - lean * edges.down, -edges.up, edges.right + extra + lean * edges.up, edges.down];
  measured.set(key, box);
  return box;
}

export function textBox(text: string, name: TextStyleName, size: number, x = 0, y = 0): Box {
  const [l, t, r, b] = inkBox(text, name);
  const k = size / 100;
  return [x + l * k, y + t * k, x + r * k, y + b * k];
}

export const union = (...boxes: Box[]): Box => [
  Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
  Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3])),
];

// Nothing is measured before the typefaces are there, or the drawing would be cut to a stand-in's size.
// Letters outside Western European (Š, ł, ő) live in their own files, fetched only when a name has one.
const ready = { basic: false, extended: false };
const started = { basic: false, extended: false };
const listeners = new Set<() => void>();
const EXTENDED = /[\u0100-\u02ff\u1d00-\u1eff]/;

function load(part: "basic" | "extended") {
  if (started[part]) return;
  started[part] = true;
  const done = () => {
    ready[part] = true;
    measured.clear();
    listeners.forEach((listener) => listener());
  };
  if (!document.fonts?.load) {
    queueMicrotask(done);
    return;
  }
  const sample = part === "basic" ? "Aa" : "Šš";
  // A typeface that fails to load is drawn with the browser's stand-in, measured the same way.
  void Promise.allSettled(Object.values(TEXT_STYLES).map((style) => document.fonts.load(font(style, 20), sample))).then(done);
}

/** True once `text` can be drawn. */
export function useArtText(text: string): boolean {
  const extended = EXTENDED.test(text);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      load("basic");
      if (extended) load("extended");
      return () => { listeners.delete(listener); };
    },
    () => ready.basic && (!extended || ready.extended),
    () => false,
  );
}
