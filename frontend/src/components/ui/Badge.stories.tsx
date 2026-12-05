import type { Meta, StoryObj } from "@storybook/react-vite";
import Badge from "./Badge.tsx";
import { GavelIcon } from "./icons/index.jsx";
import RiderBadges from "../rider/RiderBadges.jsx";

// TASTE-katalog (#9065): kittets ene badge. Teksten bærer betydningen; ikonet er valgfrit.
const meta = {
  title: "TASTE/Badge",
  component: Badge,
  args: { tone: "neutral", children: "Listed" },
  argTypes: { tone: { control: "inline-radio", options: ["neutral", "info", "success", "warning", "danger"] } },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

const TONES = [
  ["neutral", "Listed"],
  ["info", "On auction"],
  ["success", "Signed"],
  ["warning", "Expiring"],
  ["danger", "Injured"],
] as const;

/** Alle toner, med og uden ikon. */
export const Tones: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {TONES.map(([tone, text]) => <Badge key={tone} tone={tone}>{text}</Badge>)}
      </div>
      <div className="flex flex-wrap gap-2">
        {TONES.map(([tone, text]) => <Badge key={tone} tone={tone} icon={<GavelIcon size={12} aria-hidden="true" />}>{text}</Badge>)}
      </div>
    </div>
  ),
};

// Kun de mærker, rytterdatabasen viser med appearance="badge" i dag: U23 og U25
// (alder, samme tekst som label) og auktion (hele ord i rider.json badges.text).
// De øvrige har kun de gamle forkortelser og vises ikke her, før deres tekst findes.
const GAME_BADGES = ["u23", "u25", "auction"];

/** Spillets egne mærker (RiderBadges appearance="badge"): hele ord, og den korte form til telefon. */
export const GameBadges: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2"><RiderBadges badges={GAME_BADGES} appearance="badge" /></div>
      <div className="flex flex-wrap gap-2"><RiderBadges badges={GAME_BADGES} appearance="badge" short /></div>
    </div>
  ),
};

/** Lang tekst brydes aldrig inde i mærket; flere mærker brydes mellem mærkerne. */
export const Overflow: Story = {
  render: () => (
    <div className="flex w-56 flex-wrap gap-2 border border-dashed border-cz-border p-2">
      <Badge tone="warning">Contract expires at season end</Badge>
      <Badge>Listed</Badge>
      <Badge tone="danger">Injured</Badge>
    </div>
  ),
};
