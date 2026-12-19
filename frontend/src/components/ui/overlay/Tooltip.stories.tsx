import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { buttonClass } from "../buttonStyles.js";
import { SearchIcon, StarIcon } from "../icons/index.jsx";
import Kbd from "./Kbd.tsx";
import Tooltip from "./Tooltip.tsx";

// #9073 punkt 2 · Tooltip på React Aria: én sætning, kan vise knappens
// tastaturgenvej (#6915). Vises ved hover efter 250 ms og straks ved
// tastaturfokus; Escape lukker; musen kan flyttes over boblen (WCAG 1.4.13).
const meta = { title: "TASTE/Overlay/Tooltip" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const iconButton = (label: string, icon: ReactNode) => (
  <Button aria-label={label} className={buttonClass({ variant: "secondary", size: "sm" })}>{icon}</Button>
);

/** Med genvej: teksten og tasterne står i samme boble. */
export const WithShortcut: Story = {
  render: () => (
    <div className="flex h-32 items-end gap-10 ps-10">
      <Tooltip label="Search this page" shortcut="/" defaultOpen>
        {iconButton("Search this page", <SearchIcon size={16} aria-hidden="true" />)}
      </Tooltip>
      <Tooltip label="Show all shortcuts" shortcut={{ default: "?", alternates: ["Mod+/"] }} defaultOpen placement="bottom">
        {iconButton("Show all shortcuts", <StarIcon size={16} aria-hidden="true" />)}
      </Tooltip>
    </div>
  ),
};

/** Uden genvej: kun teksten. */
export const Plain: Story = {
  render: () => (
    <div className="flex h-24 items-end ps-10">
      <Tooltip label="Add to watchlist" defaultOpen>
        {iconButton("Add to watchlist", <StarIcon size={16} aria-hidden="true" />)}
      </Tooltip>
    </div>
  ),
};

/** Tasterne alene: Mod er Cmd-tegnet på Mac og Ctrl ellers; en sekvens får "then" imellem. */
export const Keys: Story = {
  render: () => (
    <dl className="grid w-max grid-cols-[auto_auto] gap-x-8 gap-y-2 text-sm">
      <dt>Single key</dt><dd><Kbd hotkey="?" /></dd>
      <dt>Chord</dt><dd><Kbd hotkey="Mod+K" /></dd>
      <dt>Sequence</dt><dd><Kbd hotkey={["G", "T"]} /></dd>
      <dt>Escape</dt><dd><Kbd hotkey="Escape" /></dd>
    </dl>
  ),
};
