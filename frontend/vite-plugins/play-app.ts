// #6584 · Play-appens mærke skal gemmes, og købslinks i server-HTML'en skjules, før noget tegnes.
// Samme greb som auth-landing.ts. Logikken bor i src/pwa/playApp.ts.
import type { Plugin } from "vite";
import { playAppGuardScript } from "../src/pwa/playApp.ts";

export function playAppPlugin(): Plugin {
  return {
    name: "cz-play-app",
    transformIndexHtml: {
      order: "pre",
      handler: () => [{ tag: "script", children: playAppGuardScript(), injectTo: "head-prepend" }],
    },
  };
}
