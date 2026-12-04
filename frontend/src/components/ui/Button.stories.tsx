import type { Meta, StoryObj } from "@storybook/react-vite";
import Button from "./Button.jsx";
import { CheckIcon, GavelIcon, PlusIcon } from "./icons/index.jsx";

// TASTE-katalog (#9065): Button i alle varianter og tilstande.
// Regler: én gold primary pr. view, rækkeknapper er secondary sm (PAGE_TEMPLATES T2),
// 44 px trykflade på telefon (MOBILE_TASTE). Kataloget viser bevidst flere primary
// side om side for at sammenligne tilstande; det er ikke et view i appen.
const meta = {
  title: "TASTE/Button",
  component: Button,
  args: { children: "Place bid", variant: "primary", size: "md" },
  argTypes: {
    variant: { control: "inline-radio", options: ["primary", "secondary", "ghost", "danger"] },
    size: { control: "inline-radio", options: ["sm", "md", "lg"] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

const VARIANTS = ["primary", "secondary", "ghost", "danger"] as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] items-center gap-4 border-b border-cz-border py-3">
      <span className="font-data text-2xs uppercase tracking-[.06em] text-cz-3">{label}</span>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

/** Alle tilstande: normal, disabled og loading for hver variant. Hover og fokus vises i "Interaktion". */
export const States: Story = {
  render: () => (
    <div className="max-w-3xl">
      {VARIANTS.map((v) => (
        <Row key={v} label={v}>
          <Button variant={v}>Normal</Button>
          <Button variant={v} disabled>Disabled</Button>
          <Button variant={v} loading>Loading</Button>
          <Button variant={v} iconLeft={<PlusIcon size={14} />}>With icon</Button>
        </Row>
      ))}
    </div>
  ),
};

/** Størrelser. sm er rækkeknappen i tabeller. */
export const Sizes: Story = {
  render: () => (
    <div className="max-w-3xl">
      {(["sm", "md", "lg"] as const).map((s) => (
        <Row key={s} label={s}>
          <Button size={s}>Place bid</Button>
          <Button size={s} variant="secondary" iconLeft={<GavelIcon size={14} />}>Bid</Button>
          <Button size={s} variant="ghost">Cancel</Button>
        </Row>
      ))}
    </div>
  ),
};

/** Fokus og hover: fokusringen er synlig med tastatur (Tab). */
export const Interaction: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button>Primary</Button>
      <Button variant="secondary" iconRight={<CheckIcon size={14} />}>Secondary</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="danger">Release rider</Button>
    </div>
  ),
};

/** Fuld bredde, som på telefon i en bundhandling. */
export const FullWidth: Story = {
  args: { fullWidth: true, children: "Save tactics" },
  render: (args) => (
    <div className="max-w-sm">
      <Button {...args} />
    </div>
  ),
};
