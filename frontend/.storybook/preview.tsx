import type { Decorator, Preview } from "@storybook/react-vite";
import { useEffect } from "react";
import "../src/index.css";

// Temaet sættes som i appen (src/lib/theme.jsx): data-theme="dark" på <html>.
const withTheme: Decorator = (Story, context) => {
  const dark = context.globals.theme === "dark";
  useEffect(() => {
    if (dark) document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, [dark]);
  return (
    <div className="min-h-screen bg-cz-body p-6 text-cz-1 font-sans">
      <Story />
    </div>
  );
};

const preview: Preview = {
  decorators: [withTheme],
  globalTypes: {
    theme: {
      description: "Tema",
      toolbar: { title: "Tema", icon: "contrast", items: [{ value: "light", title: "Lys" }, { value: "dark", title: "Mørk" }], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: "light" },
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
