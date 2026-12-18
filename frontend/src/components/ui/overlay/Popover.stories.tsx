import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "react-aria-components";
import { buttonClass } from "../buttonStyles.js";
import { FilterIcon } from "../icons/index.jsx";
import Popover from "./Popover.tsx";

// #9073 punkt 2 · Popover på React Aria: et lille panel ved en knap.
// Escape og tryk udenfor lukker, fokus går tilbage til knappen.
const meta = { title: "TASTE/Overlay/Popover" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = (
  <Button className={buttonClass({ variant: "secondary", size: "sm" })}>
    <FilterIcon size={16} aria-hidden="true" />
    Filters
  </Button>
);

/** Opslagskort (384 px): overskrift, én sætning, sekundære knapper. */
export const Card: Story = {
  render: () => (
    <div className="h-80">
      <Popover trigger={trigger} aria-labelledby="popover-story-title" defaultOpen>
        {({ close }) => (
          <div className="flex flex-col gap-3">
            <h2 id="popover-story-title" className="text-base font-semibold text-cz-1">Filters</h2>
            <p className="text-sm text-cz-2">Show riders under 25 with a climbing rating of 70 or more.</p>
            <div className="flex justify-end gap-2 border-t border-cz-border pt-3">
              <Button onPress={close} className={buttonClass({ variant: "ghost", size: "sm" })}>Reset</Button>
              <Button onPress={close} className={buttonClass({ variant: "secondary", size: "sm" })}>Show 42 riders</Button>
            </div>
          </div>
        )}
      </Popover>
    </div>
  ),
};

/** Lukket: knappen alene. */
export const Closed: Story = {
  render: () => (
    <Popover trigger={trigger} aria-label="Filters">
      <p className="text-sm text-cz-2">Filters</p>
    </Popover>
  ),
};
