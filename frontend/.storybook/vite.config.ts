import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tailwindV3CompatPlugin } from "../vite-plugins/tailwind-v3-compat.ts";

// #9065 komponent 2: kataloget taler aldrig med den rigtige database eller server.
// Klienten, kaldene og flag-opslaget byttes ud med attrapper i .storybook/mocks, også for de dynamiske
// import()-kald i RiderNameIcon. Appens egen build rører dette ikke.
const MOCKS: Record<string, string> = {
  "/src/lib/supabase.ts": fileURLToPath(new URL("./mocks/supabase.ts", import.meta.url)),
  "/src/lib/playerFeatureFlags.js": fileURLToPath(new URL("./mocks/playerFeatureFlags.ts", import.meta.url)),
  "/src/lib/apiFetch.ts": fileURLToPath(new URL("./mocks/apiFetch.ts", import.meta.url)),
};

function catalogMocks(): Plugin {
  return {
    name: "cz-storybook-mocks",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!/(^|\/)(supabase|playerFeatureFlags|apiFetch)(\.[jt]s)?$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const normalized = resolved.id.split("\\").join("/");
      for (const [suffix, mock] of Object.entries(MOCKS)) {
        if (normalized.endsWith(suffix)) return mock;
      }
      return null;
    },
  };
}

function catalogTailwindSource(): Plugin {
  return {
    name: "cz-storybook-tailwind-source",
    enforce: "pre",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").endsWith("/src/index.css")) return null;
      return `${code}\n@source "../.storybook/catalog";\n`;
    },
  };
}

// Samme CSS-kæde som appen (Tailwind 4 + v3-kompatibilitet, se vite.config.js),
// uden appens build-plugins.
export default defineConfig({
  plugins: [catalogMocks(), catalogTailwindSource(), react(), tailwindcss({ optimize: false }), tailwindV3CompatPlugin()],
});
