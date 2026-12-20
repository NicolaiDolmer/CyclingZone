import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import { loadTypescriptEslint } from "./tools/eslint-ts/ensure.mjs";

// #5271: typescript-eslint kan kun parse med TypeScript 6-API'et, mens frontend (og
// Vercels build) bruger TypeScript 7. Derfor bor typescript-eslint og TypeScript 6 i
// tools/eslint-ts med egen lock; ensure.mjs installerer mappen ved behov. Se README'en
// dér, også for hvornår mappen kan fjernes.
const tseslint = loadTypescriptEslint();
const ALL_SOURCE = ["**/*.{js,jsx,ts,tsx}"];
const TS_SOURCE = ["**/*.{ts,tsx}"];


export default [
  // v2.11: react-rules løftet fra .js-only til .{js,jsx} efter sanity-pass af 71 pre-
  // eksisterende issues (immutability, static-components, unescaped-entities, no-empty,
  // useless-assignment, purity). Se `docs/archive/` for sanity-detaljer. set-state-in-
  // effect er foreløbig slukket (forklaring nedenfor, #6618).
  // #5271: alle regler gælder også .ts/.tsx (før kun .js/.jsx, så 200+ .tsx-filer
  // slap for hooks-reglerne, dark mode-vagten og RTL-vagten).
  { ...js.configs.recommended, files: ALL_SOURCE },
  {
    files: ALL_SOURCE,
    plugins: { react, "react-hooks": reactHooks },
    languageOptions: {
      globals: {
        ...globals.browser,
        // #2423: bagt ind af `define` i vite.config.js (Vercel Skew Protection).
        __CZ_SKEW_DEPLOYMENT_ID__: "readonly",
        __CZ_SKEW_BUILD_TIME__: "readonly",
      },
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: "19.3" } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      "react/react-in-jsx-scope": "off",
      "react/prop-types": "off",
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": "off",
      // React 19-regel; 163 eksisterende load-on-mount/prop-sync-effekter (målt 14/10)
      // kræver en refaktor med adfærdsændring - migreres gradvist i #6618.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  // TypeScript-parseren til .ts/.tsx. eslintRecommended slukker de kerne-regler, som
  // TypeScript selv dækker (no-undef, no-redeclare m.fl.), og no-unused-vars skifter til
  // TS-versionen, der forstår type-imports.
  {
    files: TS_SOURCE,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      ...tseslint.configs.eslintRecommended.rules,
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["playwright.*.{js,ts}", "vite.config.{js,ts}", "tests/e2e/**/*.{js,ts}"],
    languageOptions: {
      globals: { ...globals.node },
      ecmaVersion: 2022,
      sourceType: "module",
    },
  },
  // Dark mode S3 color-guard: forhindrer regression af S2-token-migrering ved at fejle
  // hvis nogen introducerer Tailwind slate-*/gray-* i stedet for cz-tokens. Scoped til
  // .js/.jsx/.ts/.tsx (lib-helpers kan returnere className-strings).
  //
  // v2.10: udvidet til at fange text/border/ring/divide/outline-(white|black)/N opacity-
  // classes — disse antager mørk/lys baggrund og gav Panic Board light-mode contrast-bug
  // i v2.09. bg-(white|black)/N er bevidst tilladt fordi modal-scrims (ConfettiModal,
  // OnboardingModal, SetupWizardModal, Layout, TeamPage) idiomatisk bruger bg-black/60-70.
  {
    files: ALL_SOURCE,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/(?:slate|gray)-(?:50|100|200|300|400|500|600|700|800|900|950)\\b/]",
          message: "Dark mode S3: brug cz-tokens (text-cz-1/2/3, bg-cz-card, border-cz-border, …) i stedet for Tailwind slate-*/gray-*. Se @theme i frontend/src/index.css for fulde token-liste.",
        },
        {
          selector: "TemplateElement[value.raw=/(?:slate|gray)-(?:50|100|200|300|400|500|600|700|800|900|950)\\b/]",
          message: "Dark mode S3: brug cz-tokens (text-cz-1/2/3, bg-cz-card, border-cz-border, …) i stedet for Tailwind slate-*/gray-*. Se @theme i frontend/src/index.css for fulde token-liste.",
        },
        {
          selector: "Literal[value=/(?:text|border|ring|divide|outline)-(?:white|black)\\/\\d+\\b/]",
          message: "Dark mode S3: text/border-(white|black)/N antager fast tema-baggrund og bryder light mode. Brug cz-tokens (text-cz-1/2/3, border-cz-border, …). bg-(white|black)/N er tilladt for modal-scrims.",
        },
        {
          selector: "TemplateElement[value.raw=/(?:text|border|ring|divide|outline)-(?:white|black)\\/\\d+\\b/]",
          message: "Dark mode S3: text/border-(white|black)/N antager fast tema-baggrund og bryder light mode. Brug cz-tokens (text-cz-1/2/3, border-cz-border, …). bg-(white|black)/N er tilladt for modal-scrims.",
        },
        // i18n RTL-readiness (#438, prereq for #414): margin-inline-start/end er
        // logical properties som spejler korrekt i RTL. Tailwind 3.4 har ms-*/me-*
        // siden v3.3. Negative margins (-ml-, -mr-) er også dækket via \b.
        {
          selector: "Literal[value=/\\b(?:ml|mr)-(?:\\d+(?:\\.\\d+)?|auto)\\b/]",
          message: "i18n RTL: brug logical-property ms-*/me-* i stedet for ml-*/mr-* (Tailwind 3.3+). Refs #438 #409.",
        },
        {
          selector: "TemplateElement[value.raw=/\\b(?:ml|mr)-(?:\\d+(?:\\.\\d+)?|auto)\\b/]",
          message: "i18n RTL: brug logical-property ms-*/me-* i stedet for ml-*/mr-* (Tailwind 3.3+). Refs #438 #409.",
        },
      ],
    },
  },
  // dist-ssr/ = the SSR build from `npm run build`, gitignored like dist/.
  { ignores: ["node_modules/", "dist/", "dist-ssr/", "playwright-report/", "test-results/", "storybook-static/"] },
];
