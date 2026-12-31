// Fejl, der lægges ind med vilje, så vi kan se natprøven blive rød (#10064).
// Kun prøveserveren bruger dem. Spillets egen kode røres ikke.

export const FAULT_KINDS = ["js-error", "overflow", "behind-nav", "dead-button"] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];
/** Fejl i selve prøven: Safari kommer ikke i gang (første gang eller aldrig), eller tiden slipper op. */
export const RUN_FAULTS = ["no-safari-once", "no-safari", "out-of-time"] as const;
/** "all" lægger én slags fejl på hver sin side. */
export type Fault = "none" | "all" | FaultKind | (typeof RUN_FAULTS)[number];

const PAGE_FOR: Record<FaultKind, string> = {
  "js-error": "/",
  overflow: "/dashboard",
  "behind-nav": "/training",
  "dead-button": "/riders",
};

export function parseFault(value: string | undefined): Fault {
  if (!value || value === "none") return "none";
  if (value === "all" || ([...FAULT_KINDS, ...RUN_FAULTS] as readonly string[]).includes(value)) return value as Fault;
  throw new Error(`Ukendt fejl: ${value}`);
}

/** Skal Safari hindres i at komme i gang i dette forsøg? */
export const blocksStart = (fault: Fault, attempt: number) => fault === "no-safari" || (fault === "no-safari-once" && attempt === 1);

/** Et blokeret forsøg fejler altid, også når Safari når at komme i gang inden for den korte frist. */
export const withStartFault = <T>(fault: Fault, start: (attempt: number, blocked: boolean) => Promise<T>) => async (attempt: number): Promise<T> => {
  const blocked = blocksStart(fault, attempt);
  const safari = await start(attempt, blocked);
  if (blocked) throw new Error("Safari holdes tilbage med vilje");
  return safari;
};

export function faultFor(fault: Fault, pathname: string): FaultKind | null {
  return FAULT_KINDS.find((kind) => (fault === "all" || fault === kind) && PAGE_FOR[kind] === pathname) ?? null;
}

const style = (css: string) => `document.addEventListener("DOMContentLoaded", function () {
  var s = document.createElement("style"); s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s);
});`;

export function faultScript(kind: FaultKind | null): string {
  switch (kind) {
    case "js-error": return `setTimeout(function () { throw new Error("Fejl lagt ind med vilje"); }, 0);`;
    case "overflow": return style("main > * { min-width: 700px !important; }");
    case "behind-nav": return style("[data-mobile-quick-nav] { height: 240px !important; }");
    case "dead-button": return style("body::after { content: ''; position: fixed; inset: 0; z-index: 2147483647; }");
    default: return "";
  }
}
