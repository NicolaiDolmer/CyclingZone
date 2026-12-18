// Vite-plugin: emitér patch-notes-prosaen som en STATISK JSON i stedet for at
// bundte den ind i JS (#2108/#2060). SSOT er src/data/patch-notes/released/<version>.json
// (én fil pr. udgave); dette plugin læser PATCHES via src/data/patchNotes.js ved build-tid og skriver dist/patch-notes.json,
// som PatchNotesPage henter on-demand via src/lib/patchNotes.js-loaderen.
//
// Hvorfor: hele changelog-prosaen (~945 KB rå / ~215 KB gzipped) lå i den route-
// lazy PatchNotesPage-chunk og fyldte bundle-budgettet. Statisk JSON serveres af
// CDN'en uden JS-parse-omkostning og tæller ikke i dist/assets/*.js-budgettet.
//
// - build: emitFile → dist/patch-notes.json (Vercel serverer den fra roden).
// - dev + preview: middleware serverer /patch-notes.json så npm run dev og den
//   e2e-preview-server (playwright kører mod vite preview) begge kan fetche den.
//
// #3811: emitterer OGSÅ en ultra-let dist/patch-notes-meta.json ({version, date}
// for nyeste patch) — sidebarens ulæst-prik (Layout.jsx) skal IKKE hente hele
// ~945 KB-changelog'en bare for at sammenligne én dato mod localStorage.
//
// SSOT-disciplin: JSON'en genereres altid fra PATCHES — der committes ALDRIG en
// håndredigeret patch-notes.json. CI-gaten scripts/check-patch-notes-version.js
// læser de samme filer i released/, så version-bump-gaten er uændret.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { latestSeenKeyOf } from "./patch-notes-v2.ts";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.resolve(PLUGIN_DIR, "..", "src", "data", "patchNotes.js");
export const PATCH_NOTES_ASSET = "patch-notes.json";
const PATCH_NOTES_ROUTE = `/${PATCH_NOTES_ASSET}`;
export const PATCH_NOTES_META_ASSET = "patch-notes-meta.json";
const PATCH_NOTES_META_ROUTE = `/${PATCH_NOTES_META_ASSET}`;

async function loadPatches() {
  // Cache-bust import'en så en edit i data-filen afspejles ved re-build (dev-watch
  // rammer ikke dette plugin, men build/preview kører i friske processer).
  const url = `${pathToFileURL(DATA_FILE).href}?t=${Date.now()}`;
  const mod = await import(url);
  if (!Array.isArray(mod.PATCHES)) {
    throw new Error(
      `patch-notes-json: PATCHES er ikke en array i ${DATA_FILE} — kan ikke emitte JSON.`
    );
  }
  return mod.PATCHES;
}

function serializePatches(patches) {
  // Kompakt JSON (ingen pretty-print) — den skal fetches, ikke læses af mennesker;
  // SSOT'en er den formaterede .js-fil.
  return JSON.stringify(patches);
}

// #3811: nyeste = højeste `date` (ISO, sorterer korrekt som streng), IKKE
// patches[0] — PATCHES-arrayets rækkefølge er redaktionel (samme antagelse
// groupByDay i src/lib/patchNotes.js gør, som selv re-sorterer i stedet for
// at stole på kilde-rækkefølgen).
function computeLatestMeta(patches) {
  const latest = (patches || []).reduce(
    (acc, p) => (!acc || (p.date && p.date > acc.date) ? p : acc),
    null,
  );
  return { version: latest?.version ?? null, date: latest?.date ?? null };
}

function serializeMeta(patches) {
  // #8049: seenKey (dato + løbenummer inden for dagen) til menuens prik bag patch_notes_v2_8049.
  return JSON.stringify({ ...computeLatestMeta(patches), seenKey: latestSeenKeyOf(patches) });
}

export function patchNotesJsonPlugin() {
  let isSsrBuild = false;

  return {
    name: "cz-patch-notes-json",

    configResolved(config) {
      // `vite build --ssr src/entry-server.jsx` sætter build.ssr → den emitter
      // ingen client-assets og slettes af prerender.mjs, så vi springer den over
      // og undgår en overflødig dist-ssr/patch-notes.json.
      isSsrBuild = Boolean(config.build && config.build.ssr);
    },

    // Build (client-bundle): skriv JSON'en til dist-roden.
    async generateBundle() {
      if (isSsrBuild) return;
      const patches = await loadPatches();
      this.emitFile({
        type: "asset",
        fileName: PATCH_NOTES_ASSET,
        source: serializePatches(patches),
      });
      this.emitFile({
        type: "asset",
        fileName: PATCH_NOTES_META_ASSET,
        source: serializeMeta(patches),
      });
    },

    // dev-server (npm run dev): server JSON'en fra hukommelsen.
    configureServer(server) {
      server.middlewares.use(PATCH_NOTES_ROUTE, async (req, res, next) => {
        try {
          const patches = await loadPatches();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(serializePatches(patches));
        } catch (err) {
          next(err);
        }
      });
      server.middlewares.use(PATCH_NOTES_META_ROUTE, async (req, res, next) => {
        try {
          const patches = await loadPatches();
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(serializeMeta(patches));
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default patchNotesJsonPlugin;
