// Siderne i natprøven (#10064). `tap` er sidens vigtigste knap, og `then` er det, der skal ske.
// `/login` logger ind med prøvedata, og resten af siderne bruger det login.
import type { Target } from "./probes.ts";

export interface PageSpec {
  name: string;
  path: string;
  /** Står på siden, når den er færdig med at hente. */
  ready: Target;
  /** Siden har spillets bundlinje. */
  nav: boolean;
  fill?: { css: string; text: string }[];
  tap: Target;
  then: { url: string } | Target;
}

const DIALOG = '[role="dialog"]';

export const PAGES: readonly PageSpec[] = [
  { name: "Forside", path: "/", nav: false, ready: { css: "h1", text: "cycling manager" },
    tap: { css: "a", text: "^Create your team$" }, then: { url: "^/login\\?mode=signup" } },
  { name: "Login", path: "/login", nav: false, ready: { css: "#auth-password" },
    fill: [{ css: 'input[type="email"]', text: "manager@cyclingzone.test" }, { css: "#auth-password", text: "ios-safari-test" }],
    tap: { css: 'button[type="submit"]', text: "^Log in$" }, then: { url: "^/dashboard" } },
  { name: "Dashboard", path: "/dashboard", nav: true, ready: { css: "main h1", text: "E2E Racing" },
    tap: { css: "main a", text: "^Set your line-up$" }, then: { url: "^/races/race-up-1" } },
  { name: "Mit hold", path: "/team", nav: true, ready: { css: "main a", text: "Ada Pedersen" },
    tap: { css: "main a", text: "Ada Pedersen" }, then: { url: "^/riders/" } },
  { name: "Ryttere", path: "/riders", nav: true, ready: { css: "main a", text: "Hansen" },
    tap: { css: "main button", text: "^Filters" }, then: { css: DIALOG } },
  { name: "Auktioner", path: "/auctions", nav: true, ready: { css: "main a", text: "Mikkel Hansen" },
    tap: { css: "main button", text: "^More for Mikkel Hansen" }, then: { css: DIALOG } },
  { name: "Træning", path: "/training", nav: true, ready: { css: "main a", text: "Ada Pedersen" },
    tap: { css: "main button", text: "^Sessions and details for Ada" }, then: { css: "main button[aria-expanded=true]", text: "^Sessions and details for Ada" } },
  { name: "Planlægning", path: "/planning", nav: true, ready: { css: "main button", text: "change order for Ada" },
    tap: { css: "main button", text: "change order for Ada" }, then: { css: "main button[aria-expanded=true]", text: "change order for Ada" } },
  { name: "Taktik", path: "/races/race-live-1?tab=tactics", nav: true, ready: { css: "main button", text: "^Open orders for Ruben" },
    tap: { css: "main button", text: "^Open orders for Ruben" }, then: { css: DIALOG } },
  { name: "Løbsside", path: "/races/race-done-1", nav: true, ready: { css: "main h1", text: "Omloop Preview" },
    tap: { css: "main [role=tab], main button", text: "^Start list$" }, then: { css: "[role=tab][aria-selected=true]", text: "^Start list$" } },
];
