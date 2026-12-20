import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import {
  Avatar, BlockedNote, Button, Card, CategoryTag, Chip, CollapsibleSection, Divider, EmptyState, ErrorState,
  HeroStats, Link, PageLoader, ProgressMeter, Section, SectionAction, SectionHeader, SectionStack, Skeleton,
  SkeletonLines, Spinner, StatusBadge, Toast, ZonePill,
} from "../../src/components/ui";
import { buttonClass } from "../../src/components/ui/buttonStyles";
import AuthLoading from "../../src/components/ui/AuthLoading";
import BetaBadge from "../../src/components/ui/BetaBadge";
import AbilityValue from "../../src/components/ui/AbilityValue";
import ReservedBody from "../../src/components/ui/ReservedBody";
import * as Icons from "../../src/components/ui/icons";

const meta = { title: "TASTE/Surfaces" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Cards: Story = {
  render: () => (
    <SectionStack className="max-w-3xl">
      <Card className="p-4"><Avatar name="Ada Pedersen" /><p>Ada Pedersen</p></Card>
      <Card interactive className="p-4"><Link href="#results">Stage results</Link></Card>
      <Section id="results"><SectionHeader title="Results" action={<SectionAction as="a" href="#standings">Standings</SectionAction>} />
        <HeroStats items={[{ label: "Stages", value: 7 }, { label: "Wins", value: 2 }]} />
      </Section>
      <CollapsibleSection title="Team results" meta="Season 7"><p>Northern Racing</p></CollapsibleSection>
      <CollapsibleSection title="Stage 3" defaultOpen><p>Ada Pedersen</p></CollapsibleSection>
      <Divider label="Season 7" /><Divider />
      <Link id="standings" href="#results">Back to results</Link>
    </SectionStack>
  ),
};

export const Badges: Story = {
  render: () => (
    <div className="flex max-w-2xl flex-wrap items-center gap-3">
      <StatusBadge state="live" pulse>Live</StatusBadge>
      <StatusBadge state="won">Won</StatusBadge>
      <StatusBadge state="outbid">Outbid</StatusBadge>
      <StatusBadge state="closing" emphasis>Closing 0:14</StatusBadge>
      <CategoryTag>Climber</CategoryTag><CategoryTag dense>Sprinter</CategoryTag>
      <Chip>Season 7</Chip><Chip icon={<Icons.CalendarIcon size={14} />}>Stage 3</Chip>
      <ZonePill tone="neutral">Neutral</ZonePill><ZonePill tone="success">On track</ZonePill>
      <ZonePill tone="warning">At risk</ZonePill><ZonePill tone="danger">Behind</ZonePill>
      <BetaBadge stage="alpha" /><BetaBadge stage="beta" />
      {[22, 57, 78, null].map((value) => <AbilityValue key={value ?? "missing"} value={value} />)}
    </div>
  ),
};

export const Progress: Story = {
  render: () => (
    <div className="max-w-sm space-y-4">
      <ProgressMeter value={12} label="Training sessions" showValue />
      <ProgressMeter value={0} label="Scouting reports" tone="warning" />
      <ProgressMeter value={5} max={5} label="Lineup submitted" tone="success" showValue />
      <ProgressMeter value={92} label="Payroll" tone="danger" />
    </div>
  ),
};

export const Loading: Story = {
  render: () => (
    <div className="max-w-lg space-y-4">
      <PageLoader label="Loading standings" minHeight="7rem" />
      <AuthLoading />
      <Section><SectionHeader title="Race results" /><SkeletonLines lines={3} /><Skeleton className="mt-4 h-6 w-1/3" /></Section>
      <Spinner size={24} />
    </div>
  ),
};

export const EmptyAndError: Story = {
  render: function States() {
    const [retrying, setRetrying] = useState(false);
    return (
      <SectionStack className="max-w-lg">
        <EmptyState title="No riders on your list" description="Follow a rider to find them here." action={<a href="#riders" className={buttonClass({ size: "sm" })}>Browse riders</a>} />
        <ErrorState title="Could not load race results" description="Your lineup is still saved."
          action={<Button size="sm" variant="secondary" onClick={() => setRetrying(true)}>Try again</Button>} />
        <div id="riders" /><ReservedBody name="race-results" loading={retrying} rows={2} rowHeight={44}>
          <BlockedNote>Lineups open after registration.</BlockedNote>
        </ReservedBody>
      </SectionStack>
    );
  },
};

export const Toasts: Story = {
  render: function ToastExamples() {
    const [dismissed, setDismissed] = useState<string[]>([]);
    const examples = [
      { tone: "info", title: "Lineup opens", description: "Stage 3 registration opens at 19:00." },
      { tone: "success", title: "Saved", description: "Your lineup was updated." },
      { tone: "warning", title: "Deadline", description: "Registration closes at 20:00." },
      { tone: "danger", title: "Could not save", description: "Try again." },
    ];
    return (
      <div className="max-w-sm space-y-3">
        {examples.filter(({ tone }) => !dismissed.includes(tone)).map((item) => (
          <Toast key={item.tone} {...item} onClose={() => setDismissed([...dismissed, item.tone])} />
        ))}
      </div>
    );
  },
};

export const IconSet: Story = {
  render: () => (
    <ul className="grid grid-cols-3 gap-3 sm:grid-cols-6">
      {Object.entries(Icons).map(([name, Icon]) => (
        <li key={name} className="flex min-w-0 flex-col items-center gap-1 text-center text-2xs">
          <Icon size={20} aria-hidden="true" />
          <span className="break-all">{name.replace(/Icon$/, "").replace(/([a-z])([A-Z])/g, "$1 $2")}</span>
        </li>
      ))}
    </ul>
  ),
};
