import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { useLocation } from "react-router";
import ShortcutsLayer from "./ShortcutsLayer.tsx";
import ShortcutsOverview from "./ShortcutsOverview.tsx";

// #6915 · `?`-oversigten over alle genveje, bygget af den centrale liste.
// Bag kontakten keyboard_shortcuts_6915 i spillet; her vist åben.
const meta = { title: "TASTE/Overlay/Shortcuts overview" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Open({ singleKeys = true }: { singleKeys?: boolean }) {
  const [open, setOpen] = useState(true);
  const [on, setOn] = useState(singleKeys);
  return <ShortcutsOverview isOpen={open} onOpenChange={setOpen} singleKeysOn={on} onSingleKeysChange={setOn} />;
}

export const Overview: Story = { render: () => <Open /> };

/** Genveje på én tast slået fra (WCAG 2.1.4): Ctrl eller Cmd med / åbner stadig listen. */
export const SingleKeysOff: Story = { render: () => <Open singleKeys={false} /> };

function CurrentPage() {
  return <p className="text-sm text-cz-2">Current page: <output data-testid="current-path">{useLocation().pathname}</output></p>;
}

/**
 * Genvejslaget, som spillet henter det bag kontakten: `?` åbner oversigten,
 * `/` sætter fokus i søgefeltet, `G` + bogstav skifter side. Intet af det
 * fyrer, mens man skriver i et tekstfelt (Playwright-prøven trykker her).
 */
export const Live: Story = {
  render: () => (
    <>
      <ShortcutsLayer />
      <main className="flex max-w-md flex-col gap-4">
        <CurrentPage />
        <label className="flex flex-col gap-1 text-sm">
          Search riders
          <input type="search" className="rounded-cz border border-cz-border bg-cz-card px-3 py-2" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Team name
          <input type="text" className="rounded-cz border border-cz-border bg-cz-card px-3 py-2" />
        </label>
      </main>
    </>
  ),
};
