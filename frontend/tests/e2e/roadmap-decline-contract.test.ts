// Exercise the actual TSX projections with the app's EN/DA copy, in memory.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { createServer } from "vite";

test("the public decision and private own-rating projections render independently", async () => {
  const frontend = new URL("../../", import.meta.url);
  const server = await createServer({
    root: frontend.pathname,
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { PublicDeclineFeedback, PrivateDeclineFeedback } = await server.ssrLoadModule(
      "/src/components/roadmapContributions/DeclineFeedback.tsx"
    );
    for (const lng of ["en", "da"]) {
      const roadmap = JSON.parse(
        await readFile(new URL(`public/locales/${lng}/roadmap.json`, frontend), "utf8")
      );
      const i18n = createInstance();
      await i18n.use(ICU).init({ lng, resources: { [lng]: { roadmap } }, defaultNS: "roadmap" });
      const render = (component: typeof PublicDeclineFeedback, props: object) =>
        renderToStaticMarkup(
          createElement(I18nextProvider, { i18n }, createElement(component, props))
        );

      for (const decision of ["rotated", "hidden", "withdrawn", "open"]) {
        assert.equal(render(PublicDeclineFeedback, { summary: { decision, signal: "mixed" } }), "");
        assert.equal(
          render(PrivateDeclineFeedback, { feedback: { decision, ownIdeaScore: 2 } }),
          ""
        );
      }
      assert.equal(render(PrivateDeclineFeedback, { feedback: null }), "");
      const decision = "declined-after-feedback";
      const extra = { manager: "DRAFT_PRIVATE_HANDLE", item: "DRAFT_PRIVATE_ITEM" };
      const published = render(PublicDeclineFeedback, {
        summary: { decision, signal: "mixed", ownIdeaScore: 2, ...extra },
      });
      assert.equal(published, `<p>${roadmap.contributions.feedback.mixed}</p>`);
      assert.equal(
        render(PrivateDeclineFeedback, { feedback: { decision, ownIdeaScore: null, ...extra } }),
        `<p>${roadmap.contributions.feedback.noScore}</p>`
      );
      for (const ownIdeaScore of [1, 2, 3, 4, 5, 6]) {
        assert.equal(
          render(PrivateDeclineFeedback, { feedback: { decision, ownIdeaScore, ...extra } }),
          `<p>${roadmap.contributions.feedback.ownScore.replace("{score}", String(ownIdeaScore))}</p>`
        );
      }
    }
  } finally {
    await server.close();
  }
});
