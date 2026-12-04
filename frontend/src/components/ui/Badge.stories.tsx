import type { Meta, StoryObj } from "@storybook/react-vite";
import Badge from "./Badge.tsx";
import { GavelIcon } from "./icons/index.jsx";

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
