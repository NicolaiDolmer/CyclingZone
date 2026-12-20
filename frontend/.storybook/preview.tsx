import type { Decorator, Preview } from "@storybook/react-vite";
import { useEffect } from "react";
import { MemoryRouter } from "react-router";
import { I18nextProvider } from "react-i18next";
import i18n from "../src/i18n";
import "../src/index.css";

// Stort forbogstav: Storybook renderer decorators som komponenter, så hooks er tilladt (#5271).
// Temaet sættes som i appen (src/lib/theme.jsx): data-theme="dark" på <html>.
const WithTheme: Decorator = (Story, context) => {
  const dark = context.globals.theme === "dark";
  const padding = context.parameters.pageTemplate ? "" : "p-6";
  useEffect(() => {
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, [dark]);
  return (
    <div className={`min-h-screen bg-cz-body text-cz-1 font-sans ${padding}`}>
      <Story />
    </div>
  );
};

// #9065 komponent 2: navnecellen er et link og har oversat tekst (tooltips,
// skærmlæsernavne). Sproget vælges i værktøjslinjen: engelsk først, dansk under.
const WithAppContext: Decorator = (Story, context) => {
  const locale = context.globals.locale === "da" ? "da" : "en";
  useEffect(() => {
    // Som main.jsx: sproget skiftes først efter `initialized` (src/i18n/index.js:
    // "Kald ALDRIG changeLanguage før `initialized` er udsendt"), ellers kan en
    // ventende dansk init overskrive værktøjslinjens valg.
    const apply = () => {
      if (i18n.language !== locale) void i18n.changeLanguage(locale);
    };
    if (i18n.isInitialized) {
      apply();
      return undefined;
    }
    i18n.on("initialized", apply);
    return () => i18n.off("initialized", apply);
  }, [locale]);
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    </I18nextProvider>
  );
};

const preview: Preview = {
  decorators: [WithTheme, WithAppContext],
  globalTypes: {
    theme: {
      description: "Tema",
      toolbar: { title: "Tema", icon: "contrast", items: [{ value: "light", title: "Lys" }, { value: "dark", title: "Mørk" }], dynamicTitle: true },
    },
    locale: {
      description: "Sprog",
      toolbar: { title: "Sprog", icon: "globe", items: [{ value: "en", title: "English" }, { value: "da", title: "Dansk" }], dynamicTitle: true },
    },
  },
  // Playwright owns the automated axe run. The panel can still run axe on demand.
  initialGlobals: { theme: "light", locale: "en", a11y: { manual: true } },
  parameters: {
    layout: "fullscreen",
    // TASTE: computer 1440 og telefon 390 (MOBILE_TASTE).
    viewport: {
      options: {
        desktop: { name: "Computer 1440", styles: { width: "1440px", height: "900px" } },
        phone: { name: "Telefon 390", styles: { width: "390px", height: "844px" } },
      },
    },
    a11y: { test: "error" },
  },
};

export default preview;
