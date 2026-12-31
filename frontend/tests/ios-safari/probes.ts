// Det, der måles inde i siden (#10064). Hver funktion sendes som tekst til Safari og må derfor
// ikke bruge noget uden for sig selv.

export interface Target { css: string; text?: string }

/** Er elementet på siden og synligt? Med `mark` får det et mærke, så det kan trykkes på. */
export function findVisible(target: Target, mark: string | null): boolean {
  const wanted = target.text ? new RegExp(target.text) : null;
  const hit = [...document.querySelectorAll<HTMLElement>(target.css)].find((el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2 || getComputedStyle(el).visibility === "hidden") return false;
    return !wanted || wanted.test((el.getAttribute("aria-label") || el.textContent || "").trim());
  });
  if (!hit) return false;
  if (mark) {
    document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
    hit.setAttribute(mark, "");
    hit.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }
  return true;
}

/** Hvad en finger rammer midt på det mærkede element: null betyder, at knappen selv bliver ramt. */
export function coveredBy(mark: string): string | null {
  const el = document.querySelector(`[${mark}]`);
  if (!el) return "knappen forsvandt fra siden";
  const box = el.getBoundingClientRect();
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  if (!top) return "knappen er uden for skærmen";
  if (el.contains(top) || top.contains(el) && top.closest("a,button") === el) return null;
  return `<${top.tagName.toLowerCase()} class="${String(top.getAttribute("class") ?? "").slice(0, 80)}">`;
}

export function scrollToEnd(): void {
  window.scrollTo({ top: document.documentElement.scrollHeight, left: 0, behavior: "instant" });
}

export interface Layout {
  width: number;
  contentWidth: number;
  widest: string | null;
  nav: { top: number; bottom: number } | null;
  screenBottom: number;
  lowest: { bottom: number; name: string } | null;
}

/** Måles efter scrollToEnd: sidens bredde, bundlinjen og det nederste, spilleren skal kunne se. */
export function measureLayout(): Layout {
  const root = document.documentElement;
  const name = (el: Element) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 50)}"`;
  // Kun den del af elementet, der ikke er klippet væk af en kasse med egen rulning.
  const visible = (el: Element) => {
    let { top, bottom, left, right } = el.getBoundingClientRect();
    for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.position === "fixed") return null;
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect();
      top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
      left = Math.max(left, box.left); right = Math.min(right, box.right);
    }
    return bottom - top > 2 && right - left > 2 ? { top, bottom, left, right } : null;
  };
  let lowest: Layout["lowest"] = null;
  let widest: { right: number; name: string } | null = null;
  for (const el of document.querySelectorAll("main *")) {
    const style = getComputedStyle(el);
    if (style.position === "fixed" || style.visibility === "hidden" || style.opacity === "0") continue;
    const ownText = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim());
    if (!ownText && !el.matches("a,button,input,select,img,svg")) continue;
    const box = visible(el);
    if (!box) continue;
    if (!lowest || box.bottom > lowest.bottom) lowest = { bottom: box.bottom, name: name(el) };
    if (box.right > root.clientWidth + 1 && (!widest || box.right > widest.right)) widest = { right: box.right, name: name(el) };
  }
  const nav = [...document.querySelectorAll("[data-mobile-quick-nav]")].map((el) => el.getBoundingClientRect()).find((box) => box.height > 0);
  return {
    width: root.clientWidth,
    contentWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
    widest: widest?.name ?? null,
    nav: nav ? { top: nav.top, bottom: nav.bottom } : null,
    screenBottom: window.innerHeight,
    lowest,
  };
}

export function readErrors(): string[] {
  return (window as unknown as { __czErrors?: string[] }).__czErrors ?? ["prøvens egen fejlliste mangler på siden"];
}

export function currentUrl(): string { return location.pathname + location.search; }

/** Før et nyt forsøg på en side, der vises uden login. Spillet gemmer login begge steder. */
export function forgetLogin(): void {
  localStorage.clear();
  sessionStorage.clear();
  for (const cookie of document.cookie.split(";")) document.cookie = `${cookie.split("=")[0].trim()}=; Path=/; Max-Age=0`;
}
