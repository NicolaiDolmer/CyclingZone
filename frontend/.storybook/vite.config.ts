import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tailwindV3CompatPlugin } from "../vite-plugins/tailwind-v3-compat.ts";

// Samme CSS-kæde som appen (Tailwind 4 + v3-kompatibilitet, se vite.config.js),
// uden appens build-plugins.
export default defineConfig({
  plugins: [react(), tailwindcss({ optimize: false }), tailwindV3CompatPlugin()],
});
