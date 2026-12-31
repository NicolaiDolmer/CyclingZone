// #9085 · Kører før hver prøvefil (vitest.config.ts → setupFiles).
import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import { server } from "./support/server.ts";
import { installMatchMedia } from "./support/viewport.ts";

// En prøve venter på data, til de er der. Standarden på 1 sekund slog fejl på en
// travl GitHub-maskine (main, 31/12). Grænsen fanger kun et svar, der aldrig
// kommer; den måler ikke fart. Den er kortere end testTimeout i vitest.config.ts,
// så det er den manglende værdi, der står i fejlen.
configure({ asyncUtilTimeout: 5_000 });

// Et kald uden et beskrevet svar er en fejl i prøven, ikke et rigtigt kald.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());

beforeEach(() => {
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

// jsdom regner ikke layout, så `offsetParent` er altid null. Appens fokusfælde
// (hooks/useModalA11y.js) bruger den til at springe skjulte elementer over og
// ville ellers aldrig finde noget at fokusere. Her svarer den som en browser
// uden CSS: et element i dokumentet er synligt, medmindre det har `hidden`.
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get(this: HTMLElement) {
    if (!this.isConnected || this.closest("[hidden]")) return null;
    return this.parentElement;
  },
});

// jsdom har ikke scrollIntoView; tabellens tastaturnavigation kalder den.
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
