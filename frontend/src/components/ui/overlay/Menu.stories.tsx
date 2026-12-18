import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "react-aria-components";
import { buttonClass } from "../buttonStyles.js";
import { EyeIcon, ExchangeIcon, MoreIcon, StarIcon, TrashIcon, UserIcon } from "../icons/index.jsx";
import { Menu, MenuItem, MenuSection, MenuSeparator, MenuTrigger } from "./Menu.tsx";

// #9073 punkt 2 · Menu på React Aria: handlinger på en ting (TASTE §5a).
// Piletaster, Home/End, første bogstav, Escape og fokus tilbage til knappen.
const meta = { title: "TASTE/Overlay/Menu" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = (
  <Button aria-label="Actions for A. Pedersen" className={buttonClass({ variant: "secondary", size: "sm" })}>
    <MoreIcon size={16} aria-hidden="true" />
  </Button>
);

/** Rækkemenuen for en rytter: ikon i fast plads, genvej til højre, grupper adskilt af en hairline. */
export const RiderActions: Story = {
  render: () => (
    <div className="h-96">
      <MenuTrigger trigger={trigger} defaultOpen>
        <Menu aria-label="Actions for A. Pedersen">
          <MenuSection>
            <MenuItem id="profile" icon={<UserIcon size={16} />} shortcut="Enter">Open profile</MenuItem>
            <MenuItem id="compare" icon={<ExchangeIcon size={16} />} shortcut="C">Compare</MenuItem>
            <MenuItem id="watch" icon={<StarIcon size={16} />} shortcut="W">Add to watchlist</MenuItem>
          </MenuSection>
          <MenuSeparator />
          <MenuSection title="Contract">
            <MenuItem id="scout" icon={<EyeIcon size={16} />}>Send a scout</MenuItem>
            <MenuItem id="release" icon={<TrashIcon size={16} />} danger>Release rider</MenuItem>
          </MenuSection>
        </Menu>
      </MenuTrigger>
    </div>
  ),
};

/** Lukket: knappen alene. Klik, Enter eller mellemrum åbner; pil ned åbner og går til første punkt. */
export const Closed: Story = {
  render: () => (
    <MenuTrigger trigger={trigger}>
      <Menu aria-label="Actions for A. Pedersen">
        <MenuItem id="profile" icon={<UserIcon size={16} />}>Open profile</MenuItem>
        <MenuItem id="compare" icon={<ExchangeIcon size={16} />}>Compare</MenuItem>
        <MenuItem id="disabled" icon={<StarIcon size={16} />} isDisabled>Watchlist is full</MenuItem>
      </Menu>
    </MenuTrigger>
  ),
};

/** Lange navne brydes ikke ud af menuen, og menuen er aldrig bredere end skærmen. */
export const LongLabels: Story = {
  render: () => (
    <div className="h-80">
      <MenuTrigger trigger={trigger} defaultOpen>
        <Menu aria-label="Actions for Alexander Kristoffersen-Hjelmeland">
          <MenuItem id="a" icon={<UserIcon size={16} />}>Open the profile of Alexander Kristoffersen-Hjelmeland</MenuItem>
          <MenuItem id="b" icon={<ExchangeIcon size={16} />} shortcut="Mod+Shift+C">Compare with the current leader of the team</MenuItem>
        </Menu>
      </MenuTrigger>
    </div>
  ),
};
