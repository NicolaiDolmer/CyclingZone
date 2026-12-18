import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { useLocation } from "react-router";
import ShortcutsLayer from "./ShortcutsLayer.tsx";
import ShortcutsOverview from "./ShortcutsOverview.tsx";
import { Button } from "react-aria-components";
import { Dialog } from "../ui/overlay/Dialog.tsx";
import { buttonClass } from "../ui/buttonStyles.js";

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
const field = "rounded-cz border border-cz-border bg-cz-card px-3 py-2";

/**
 * Laget som i spillet, med alle fire slags skrivefelter (input, textarea,
 * contenteditable, combobox), en knap til fokusprøven og et modalt vindue:
 * ingen genvej må fyre fra et felt eller bag vinduet.
 */
export const Live: Story = {
  render: () => (
    <>
      <ShortcutsLayer />
      <main className="flex max-w-md flex-col gap-4">
        <CurrentPage />
        <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })}>Rider profile</button>
        <label className="flex flex-col gap-1 text-sm">
          Search riders
          <input type="search" className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Team name
          <input type="text" className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Notes
          <textarea className={field} />
        </label>
        {/* Bevidst uden role: et rå, tomt contenteditable skal også stoppe genvejene. */}
        <div className="flex flex-col gap-1 text-sm">
          Message
          <div contentEditable data-testid="raw-editable" className={`${field} min-h-16`} />
        </div>
        <div role="combobox" tabIndex={0} aria-label="Pick a rider" aria-expanded="false" aria-controls="rider-options" className={`${field} text-sm`}>
          Choose
        </div>
        <ul id="rider-options" hidden />
        <Dialog trigger={<Button className={buttonClass({ variant: "secondary", size: "sm" })}>Team settings</Button>} title="Team settings">
          <p>Nothing to change yet.</p>
        </Dialog>
      </main>
    </>
  ),
};
