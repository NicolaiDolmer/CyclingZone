// #9329 · Det, øjet overser i en bred tabel, målt i en rigtig browser: skåret tekst, kolonner
// der rører hinanden, ord delt midt over, og kolonner der kunne ses før, men ikke længere kan.
// Deles af alle tabeller på tabelstandarden (også Mit Hold).
import type { Page } from "@playwright/test";

/** Mindste luft mellem indholdet i to nabokolonner (ejer 23/12). */
export const MIN_GAP = 8;
/** Evnerne er én samlet matrix (TASTE P22): deres navne skal kunne skelnes, ikke stå 8 px fra hinanden. */
export const MIN_ABILITY_GAP = 3;

export interface TableLegibility {
  /** Kolonner, der kan ses i fuld bredde uden at rulle, i visningens orden. */
  seen: string[];
  /** Kolonner uden for rammen eller bag en fast kolonne. */
  hidden: string[];
  /** Hvor langt der skal rulles til siden for at se resten. */
  scroll: number;
  /** Tekst, flag eller ikon, der er skåret over, i en celle, der ellers kan ses. */
  cut: string[];
  /** Nabokolonner med for lidt luft. */
  tight: string[];
  /** Overskrifter med et ord delt over to linjer, eller med flere end to linjer. */
  brokenHeads: string[];
}

/** Måler den synlige tabel på siden, som den står uden at rulle til siden. */
export async function tableLegibility(page: Page): Promise<TableLegibility> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(({ minGap, minAbilityGap }) => {
    type Box = { left: number; right: number; top: number };
    const table = [...document.querySelectorAll<HTMLTableElement>("main table")].filter((t) => t.offsetParent).pop();
    if (!table) throw new Error("ingen synlig tabel");
    const frame = table.parentElement!;
    const bounds = frame.getBoundingClientRect();
    const edge = Math.min(bounds.left + frame.clientLeft + frame.clientWidth, innerWidth);
    const heads = [...table.querySelectorAll<HTMLElement>("thead tr:last-child th")];
    const rows = [...table.querySelectorAll<HTMLTableRowElement>("tbody tr")].filter((r) => r.cells.length === heads.length);

    if (!rows.length) throw new Error("ingen rækker med samme antal celler som overskriften");

    /** Tekstens egne felter. Skjult tekst til skærmlæsere tæller ikke med. */
    const textBoxes = (el: Element): Box[] => {
      const out: Box[] = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only,.invisible,option")) continue;
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 1) out.push(r);
      }
      return out;
    };
    /** Alt, der ses i cellen: tekst, ikoner, flag, knapper og farvede brikker. */
    const ink = (el: Element): Box | null => {
      const boxes = [...textBoxes(el)];
      for (const x of el.querySelectorAll("svg,img,[role=img],button,select,input,[data-ability-value],[data-badge]")) {
        const r = x.getBoundingClientRect();
        // En knap uden streg og farve er kun en usynlig klikflade: dens tekst og ikon er målt for sig.
        const look = getComputedStyle(x);
        if (x.tagName === "BUTTON" && !parseFloat(look.borderLeftWidth) && look.backgroundColor === "rgba(0, 0, 0, 0)") continue;
        if (r.width > 1 && !x.closest(".sr-only") && getComputedStyle(x).visibility !== "hidden" && Number(getComputedStyle(x).opacity) > 0.05
          && !(x.tagName === "BUTTON" && x.closest("th"))) boxes.push(r);
      }
      return boxes.length ? { left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), top: boxes[0].top } : null;
    };

    const label = (th: HTMLElement) => (th.innerText || th.textContent || "").replace(/[\u2060\u00ad]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    const names = heads.map((th, i) => label(th) || th.dataset.colKey || `#${i}`);
    const sticky = heads.map((th) => getComputedStyle(th).position === "sticky" && getComputedStyle(th).right !== "auto");
    const boxes = heads.map((th) => th.getBoundingClientRect());
    // En fast kolonne til højre dækker det, der ligger under den.
    const end = Math.min(edge, ...boxes.filter((_, i) => sticky[i]).map((b) => b.left));
    const limit = (i: number) => (sticky[i] ? edge : end);
    const full = boxes.map((b, i) => b.right <= limit(i) + 1);
    const partly = boxes.map((b, i) => !full[i] && b.left < limit(i) - 1);

    const cut = new Set<string>();
    const tight = new Map<string, number>();
    const ability = heads.map((th) => getComputedStyle(th).textAlign === "center");
    for (const row of [heads, ...rows.map((r) => [...r.cells] as HTMLElement[])]) {
      let before: { i: number; right: number } | null = null;
      row.forEach((cell, i) => {
        if (partly[i]) for (const b of textBoxes(cell)) if (b.left < limit(i) - 1 && b.right > limit(i) + 1) cut.add(`${names[i]}: «${cell.innerText.trim().slice(0, 40)}» ved kanten`);
        if (!full[i]) return;
        for (const el of cell.querySelectorAll<HTMLElement>("*")) {
          const s = getComputedStyle(el);
          if (el.clientWidth && el.scrollWidth > el.clientWidth + 1 && s.overflowX !== "visible" && !el.closest(".sr-only")) cut.add(`${names[i]}: «${el.innerText.trim().slice(0, 40)}» i cellen`);
        }
        // Flag, kurver og ikoner skal ligge helt inde i deres egen celle: nabocellen dækker resten.
        const own = cell.getBoundingClientRect();
        for (const x of cell.querySelectorAll("svg,img,[role=img]")) {
          const r = x.getBoundingClientRect();
          if (r.width > 1 && (r.left < own.left - 0.6 || r.right > own.right + 0.6)) cut.add(`${names[i]}: ${x.getAttribute("aria-label") ?? "ikon"} går ud over cellen`);
        }
        const box = ink(cell);
        if (!box) return;
        if (before) {
          const need = ability[before.i] && ability[i] ? minAbilityGap : minGap;
          const gap = Math.round((box.left - before.right) * 10) / 10;
          if (gap < need - 0.6) {
            const pair = `${names[before.i]} | ${names[i]}`;
            tight.set(pair, Math.min(tight.get(pair) ?? Infinity, gap));
          }
        }
        before = { i, right: box.right };
      });
    }

    const brokenHeads = heads.flatMap((th, i) => {
      const range = document.createRange();
      const walk = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
      const lines = new Set(textBoxes(th).map((b) => Math.round(b.top)));
      let broken = lines.size > 2;
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (node.parentElement?.closest(".sr-only,.invisible")) continue;
        for (const word of (node.textContent ?? "").matchAll(/[^\s\u2060-]+/g)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top))).size > 1) broken = true;
        }
      }
      return broken ? [names[i]] : [];
    });
    return {
      seen: names.filter((_, i) => full[i]),
      hidden: names.filter((_, i) => !full[i]),
      scroll: frame.scrollWidth - frame.clientWidth,
      cut: [...cut],
      tight: [...tight].map(([pair, gap]) => `${pair}: ${gap}`),
      brokenHeads,
    };
  }, { minGap: MIN_GAP, minAbilityGap: MIN_ABILITY_GAP });
}
