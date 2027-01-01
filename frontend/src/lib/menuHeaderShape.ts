// #9181: formen på menuens top fra sidst, pr. spiller. Aldrig beløb.
export interface MenuHeaderShape {
  mode: "balance" | "available";
  /** Antal cifre i det beløb, der er til rådighed: et langt beløb fylder to linjer. */
  digits: number;
  division: boolean;
  sales: boolean;
  pro: "pro" | "founder" | null;
}

/** Første besøg på enheden: den mest almindelige form. */
export const DEFAULT_MENU_HEADER: MenuHeaderShape = { mode: "balance", digits: 6, division: true, sales: false, pro: null };

const storageKey = (viewerId: string) => `cz-menu-header:${viewerId}`;

export function readMenuHeader(viewerId: string | undefined): MenuHeaderShape {
  if (!viewerId) return DEFAULT_MENU_HEADER;
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(storageKey(viewerId)) ?? "null") as Partial<MenuHeaderShape> | null;
    if (!saved || typeof saved !== "object") return DEFAULT_MENU_HEADER;
    return {
      mode: saved.mode === "available" ? "available" : "balance",
      digits: Number.isInteger(saved.digits) ? Math.min(Math.max(Number(saved.digits), 1), 15) : DEFAULT_MENU_HEADER.digits,
      division: saved.division !== false,
      sales: saved.sales === true,
      pro: saved.pro === "pro" || saved.pro === "founder" ? saved.pro : null,
    };
  } catch {
    return DEFAULT_MENU_HEADER;
  }
}

export function writeMenuHeader(viewerId: string, known: Partial<MenuHeaderShape>): void {
  try {
    globalThis.localStorage?.setItem(storageKey(viewerId), JSON.stringify({ ...readMenuHeader(viewerId), ...known }));
  } catch {
    // Privat vindue eller fuldt lager: næste gang bruges standardformen.
  }
}
