import type { StorybookConfig } from "@storybook/react-vite";

// TASTE-kataloget (ejer 25/11, #8737 beslutning 5; programmet #9065).
// Én historie pr. komponent med alle tilstande, i lys og mørk, 1440 og 390 px.
// Kun devDependency: intet herfra kommer med i spillerens pakke.
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(ts|tsx)", "./catalog/*.stories.tsx"],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  framework: {
    name: "@storybook/react-vite",
    // Egen, lille Vite-config: appens config bærer Sentry-upload, prerender,
    // release-metadata og SSR, som kataloget ikke skal have.
    options: { builder: { viteConfigPath: ".storybook/vite.config.ts" } },
  },
  // Oversættelser hentes som i appen fra /locales (#9065 komponent 2).
  staticDirs: ["../public"],
  core: { disableTelemetry: true },
};

export default config;
