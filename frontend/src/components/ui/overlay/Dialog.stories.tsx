import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "react-aria-components";
import { buttonClass } from "../buttonStyles.js";
import { Dialog, Sheet } from "./Dialog.tsx";

// #9073 punkt 2 · Dialog og Sheet på React Aria. Fokus-fælde, Escape, fokus
// tilbage til knappen og scroll-lås på siden bagved. Sheet er et bundark på
// telefon (390 px) og et vindue på computer (1440 px).
const meta = { title: "TASTE/Overlay/Dialog" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const openButton = (label: string) => (
  <Button className={buttonClass({ variant: "secondary", size: "sm" })}>{label}</Button>
);

/** Bekræftelse med penge: tryk udenfor lukker ikke, så et fejltryk aldrig sletter valget. */
export const Confirm: Story = {
  render: () => (
    <Dialog
      trigger={openButton("Place bid")}
      defaultOpen
      role="alertdialog"
      isDismissable={false}
      title="Bid 1,400,000 CZ$ on A. Pedersen?"
      description="The money is held until the auction closes tonight at 20:00."
      size="sm"
      footer={({ close }) => (
        <>
          <Button onPress={close} className={buttonClass({ variant: "ghost", size: "sm" })}>Cancel</Button>
          <Button onPress={close} className={buttonClass({ variant: "secondary", size: "sm" })}>Place bid</Button>
        </>
      )}
    >
      <p>You have 2,150,000 CZ$ left after this bid.</p>
    </Dialog>
  ),
};

/** Bundark: på telefon fra bunden med greb, på computer som vindue. Arkets ene guld-knap er tilladt. */
// Et vindue oven på et andet: Tilbage og Escape lukker kun det øverste.
export const Stacked: Story = {
  render: () => (
    <Dialog trigger={openButton("Team settings")} title="Team settings" size="sm">
      <p className="mb-3">Change the name, colours and home country of your team.</p>
      <Dialog
        trigger={openButton("Rename team")}
        title="Rename team"
        size="sm"
      >
        <p>The new name is shown from the next race.</p>
      </Dialog>
    </Dialog>
  ),
};

export const BottomSheet: Story = {
  render: () => (
    <Sheet
      trigger={openButton("Actions")}
      defaultOpen
      title="A. Pedersen"
      description="Climber, 24 years, Denmark"
      footer={({ close }) => (
        <Button onPress={close} className={buttonClass({ variant: "primary", fullWidth: true })}>Open profile</Button>
      )}
    >
      <ul className="divide-y divide-cz-border">
        <li className="py-2.5">Compare</li>
        <li className="py-2.5">Add to watchlist</li>
      </ul>
    </Sheet>
  ),
};

/** Langt indhold ruller inde i vinduet; titel og knapper bliver stående. */
export const LongContent: Story = {
  render: () => (
    <Dialog
      trigger={openButton("Season rules")}
      defaultOpen
      title="Season rules"
      footer={({ close }) => (
        <Button onPress={close} className={buttonClass({ variant: "secondary", size: "sm" })}>Close</Button>
      )}
    >
      {Array.from({ length: 30 }, (_, i) => (
        <p key={i} className="py-1">Rule {i + 1}: each team starts at least six riders in a stage race.</p>
      ))}
    </Dialog>
  ),
};
