import { render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { expect, test } from "vitest";
import raceFilm from "../../public/locales/en/raceFilm.json";
import races from "../../public/locales/en/races.json";
import { FilmStamp } from "../../src/components/race/v6/V6FilmStamp.tsx";
import { createTestI18n } from "./support/i18n.ts";

test("a repeated kilometre with no time leaves the stamp visually empty", () => {
  const i18n = createTestI18n();
  i18n.addResourceBundle("en", "races", races);
  i18n.addResourceBundle("en", "raceFilm", raceFilm);
  const line = { race: { km: 42, joined: true } };
  render(
    <I18nextProvider i18n={i18n}>
      <button type="button"><FilmStamp line={line} label="km 42" time={null} />A group is dropped</button>
      <button type="button"><FilmStamp line={{ race: { km: 43, joined: true, earlier: true } }} label="km 43" time={null} />He holds on</button>
      <button type="button"><FilmStamp line={{}} label="km 42" time={null} />The field rides on</button>
    </I18nextProvider>,
  );
  const row = screen.getByRole("button", { name: /42.*A group is dropped/ });
  expect(row).toHaveAccessibleName(/km 42, Not timed\.\s*A group is dropped/);
  expect(within(row).getByText(`km 42, ${raceFilm.notTimed}.`)).toHaveClass("sr-only");
  // Tiden er kendt, men ligger før linjen over. Så er den ikke "ikke målt".
  expect(screen.getByRole("button", { name: /He holds on/ })).toHaveAccessibleName(/^km 43\s*He holds on$/);
  const legacy = screen.getByRole("button", { name: /^km 42\s*The field rides on$/ });
  expect(within(legacy).getByText("km 42")).not.toHaveClass("sr-only");
});
