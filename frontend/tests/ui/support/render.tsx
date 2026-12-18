// #9085 · Tegn en skærmdel med det, appen altid giver den: oversættelser og en
// router (links). `user` er Testing Librarys bruger: rigtige klik og tastetryk
// i den rækkefølge en browser sender dem.
import type { ReactElement, ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestI18n } from "./i18n.ts";

export function renderUi(ui: ReactElement, { route = "/" }: { route?: string } = {}) {
  const i18n = createTestI18n();
  const user = userEvent.setup();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
    </I18nextProvider>
  );
  return { user, ...render(ui, { wrapper: Wrapper }) };
}
