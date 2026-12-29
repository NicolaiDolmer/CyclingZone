// Fra en genindlæsning er sat i gang, til den nye side overtager, kan den gamle
// stadig bruges. Et valg truffet i det vindue forsvinder uden besked, så siden
// tager ikke imod tryk, taster eller skærmlæser imens (`inert`).
// Siden må aldrig blive ved med at være død. Låsen slippes derfor, når
//   - der er gået RELOAD_LOCK_MS, også hvis nettet er væk, og den nye side aldrig kommer
//   - noget på siden beder browseren spørge "vil du forlade siden?", for spilleren kan svare nej
//   - siden hentes frem fra browserens hukommelse (`persisted`; pageshow kommer også ved
//     en helt almindelig indlæsning, og den må ikke slippe låsen)
export const RELOAD_LOCK_MS = 5_000;

type LockEvent = {
  persisted?: boolean; defaultPrevented?: boolean;
  key?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  preventDefault?: () => void; stopImmediatePropagation?: () => void;
};
type LockEventType = "pageshow" | "beforeunload" | "keydown" | "beforeinput";
type LockListener = (event: LockEvent) => void;
type Focusable = { isConnected?: boolean; focus?: (options?: { preventScroll: boolean }) => void };
type LockWindow = {
  document?: { documentElement?: { inert?: boolean } | null; activeElement?: Focusable | null; body?: unknown };
  setTimeout?: (fn: () => void, ms: number) => unknown;
  addEventListener?: (type: LockEventType, fn: LockListener, capture: boolean) => void;
  removeEventListener?: (type: LockEventType, fn: LockListener, capture: boolean) => void;
};

// Safari lader et felt beholde markøren, selv om siden er `inert`, så tasterne
// stoppes også her. Browserens egne genveje (Ctrl, Cmd, Alt og F-taster) virker stadig.
const blockTyping: LockListener = (event) => {
  event.stopImmediatePropagation?.();
  if (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(event.key ?? "")) return;
  event.preventDefault?.();
};

export function holdInputDuringReload(win: LockWindow | undefined): void {
  const doc = win?.document;
  const root = doc?.documentElement;
  if (!win || !doc || !root || root.inert || !win.setTimeout) return;
  const focused = doc.activeElement;
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    root.inert = false;
    for (const [type, listener, capture] of listeners) win.removeEventListener?.(type, listener, capture);
    // Chrome fjerner markøren fra feltet. Giv den tilbage, så spilleren kan skrive videre.
    if (focused && focused !== doc.body && focused.isConnected) focused.focus?.({ preventScroll: true });
  };
  const listeners: Array<[LockEventType, LockListener, boolean]> = [
    // Sat op til sidst og uden capture, så sidens egne vagter har svaret, når den kaldes.
    ["beforeunload", (event) => { if (event.defaultPrevented) release(); }, false],
    ["pageshow", (event) => { if (event.persisted) release(); }, false],
    ["keydown", blockTyping, true],
    ["beforeinput", blockTyping, true],
  ];
  root.inert = true;
  for (const [type, listener, capture] of listeners) win.addEventListener?.(type, listener, capture);
  win.setTimeout(release, RELOAD_LOCK_MS);
}
