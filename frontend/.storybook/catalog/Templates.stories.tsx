import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { CATALOG_RIDERS } from "../mocks/catalogData";
import {
  Avatar, Button, EmptyState, ErrorState, HeroStats, PageHeader, Section, SectionHeader, Tab, TabList, TabPanel, Tabs,
} from "../../src/components/ui";
import ReservedBody from "../../src/components/ui/ReservedBody";
import { RiderTable } from "./Table.stories";

const meta = { title: "TASTE/Templates", parameters: { pageTemplate: true } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
type State = "ready" | "loading" | "empty" | "error";
type Template = "t1" | "t2" | "t3";

function TemplateExample({ template, initialState }: { template: Template; initialState: State }) {
  const [state, setState] = useState(initialState);
  const [tab, setTab] = useState("overview");
  const width = { t1: "max-w-4xl", t2: "max-w-[1600px]", t3: "max-w-5xl" }[template];
  const title = { t1: "Team schedule", t2: "Riders", t3: "Ada Pedersen" }[template];
  const section = { t1: "Upcoming races", t2: "Rider directory", t3: "Season results" }[template];

  const content = (
    <Section>
      <SectionHeader title={section} />
      <ReservedBody name={section} loading={state === "loading"} rows={3} rowHeight={44}>
        {state === "empty" && <EmptyState title="Nothing scheduled" description="Browse races to find your next start."
          action={<Button size="sm" onClick={() => setState("ready")}>Browse races</Button>} />}
        {state === "error" && <ErrorState title="Could not load results" description="Your saved lineup is safe."
          action={<Button size="sm" variant="secondary" onClick={() => setState("ready")}>Try again</Button>} />}
        {state === "ready" && (template === "t2" ? <RiderTable /> : (
          <ul className="divide-y divide-cz-border">
            <li className="py-3">Aalborg Classic <span className="ml-2 text-sm text-cz-2">Stage 3</span></li>
            <li className="py-3">Flanders Tour <span className="ml-2 text-sm text-cz-2">Stage 1</span></li>
            <li className="py-3">Tour of Zeeland <span className="ml-2 text-sm text-cz-2">Stage 5</span></li>
          </ul>
        ))}
      </ReservedBody>
    </Section>
  );

  return (
    <main className={`mx-auto min-w-0 px-4 pt-7 pb-16 sm:px-8 ${width}`}>
      {template === "t3" ? (
        <Section className="mb-6" borderClass="border-cz-border border-t-2 border-t-cz-accent">
          <div className="flex items-start gap-4">
            <Avatar name={`${CATALOG_RIDERS.plain.firstname} ${CATALOG_RIDERS.plain.lastname}`} />
            <PageHeader title={title} subtitle="Northern Racing" />
          </div>
          <HeroStats items={[{ label: "Starts", value: 18 }, { label: "Wins", value: 2 }]} />
        </Section>
      ) : <PageHeader title={title} subtitle="Season 7" />}
      <Tabs value={tab} onChange={setTab}>
        <TabList label={title} className="mb-4"><Tab value="overview">Overview</Tab><Tab value="history">History</Tab></TabList>
        <TabPanel value="overview">{content}</TabPanel>
        <TabPanel value="history"><Section><SectionHeader title="Season 6" /><p>Aalborg Classic · 3rd</p></Section></TabPanel>
      </Tabs>
    </main>
  );
}

function example(template: Template, state: State): Story {
  return { render: () => <TemplateExample template={template} initialState={state} /> };
}

export const T1Ready = example("t1", "ready");
export const T1Loading = example("t1", "loading");
export const T1Empty = example("t1", "empty");
export const T1Error = example("t1", "error");
export const T2Ready = example("t2", "ready");
export const T2Loading = example("t2", "loading");
export const T2Empty = example("t2", "empty");
export const T2Error = example("t2", "error");
export const T3Ready = example("t3", "ready");
export const T3Loading = example("t3", "loading");
export const T3Empty = example("t3", "empty");
export const T3Error = example("t3", "error");
