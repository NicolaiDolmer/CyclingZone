import type { Meta, StoryObj } from "@storybook/react-vite";
import { useLayoutEffect, useState } from "react";
import { CATALOG_RIDERS } from "../mocks/catalogData";
import MobileQuickNav from "../../src/components/MobileQuickNav";
import { RiderCardOverlay } from "../../src/components/ui/RiderHoverCard";
import {
  AmountInput, Button, Checkbox, Dropdown, Field, Input, MenuItem, Modal, Radio, Segmented,
  Select, Tab, TabList, TabPanel, Tabs, Textarea, Toggle, Tooltip,
} from "../../src/components/ui";

const meta = { title: "TASTE/Controls" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const FormFields: Story = {
  render: () => (
    <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
      <Field label="Team name" htmlFor="team-name" helper="Shown on the standings.">
        <Input id="team-name" defaultValue="Northern Racing" />
      </Field>
      <Field label="Strategy" htmlFor="strategy">
        <Select id="strategy" defaultValue="gc"><option value="gc">General classification</option><option value="stage">Stage wins</option></Select>
      </Field>
      <Field label="Budget" htmlFor="budget" helper="Amounts are in CZ$."><AmountInput id="budget" value={150000} /></Field>
      <Field label="Bid" htmlFor="bid" error="Exceeds remaining balance.">
        <Input id="bid" defaultValue="1,400,000" error aria-invalid="true" aria-describedby="bid-error" />
        <span id="bid-error" className="sr-only">Exceeds remaining balance.</span>
      </Field>
      <Field label="Team tactics" htmlFor="tactics"><Textarea id="tactics" rows={3} defaultValue="Protect the leader on the final climb." /></Field>
      <Field label="Division" htmlFor="division" helper="Assigned at season start."><Input id="division" defaultValue="Division 3" disabled /></Field>
    </div>
  ),
};

export const Choices: Story = {
  render: () => (
    <div className="max-w-sm space-y-4">
      <fieldset className="space-y-2"><legend>Lineup</legend>
        <Checkbox id="leader" label="Leader" defaultChecked />
        <Checkbox id="support" label="Support" />
        <Checkbox id="reserve" label="Reserve" disabled />
      </fieldset>
      <fieldset className="space-y-2"><legend>Race goal</legend>
        <Radio id="stage-win" name="goal" label="Stage win" defaultChecked />
        <Radio id="classification" name="goal" label="General classification" />
      </fieldset>
      <Toggle id="notify-on" label="Deadline reminders" defaultChecked />
      <Toggle id="notify-off" label="Bid updates" />
      <Toggle id="notify-disabled" label="System notices" checked disabled />
    </div>
  ),
};

export const Navigation: Story = {
  render: function NavigationStory() {
    const [tab, setTab] = useState("results");
    const [period, setPeriod] = useState("current");
    return (
      <div className="max-w-xl space-y-4">
        <Tabs value={tab} onChange={setTab}>
          <TabList label="Rider profile" fit overflowHint>
            <Tab value="results">Results</Tab><Tab value="training">Training</Tab><Tab value="contract">Contract</Tab>
          </TabList>
          <TabPanel value="results"><p>Aalborg Classic · 3rd</p></TabPanel>
          <TabPanel value="training"><p>Endurance</p></TabPanel>
          <TabPanel value="contract"><p>Northern Racing · Season 7</p></TabPanel>
        </Tabs>
        <Segmented label="Season" value={period} onChange={setPeriod} options={[
          { label: "Current", value: "current" }, { label: "Previous", value: "previous" },
        ]} />
      </div>
    );
  },
};

export const DefaultMenu: Story = {
  render: () => (
    <div className="min-h-48">
      <Dropdown defaultOpen trigger={({ open, toggle }: { open: boolean; toggle: () => void }) => <Button variant="secondary" aria-expanded={open} aria-haspopup="menu" onClick={toggle}>Rider actions</Button>}>
        <MenuItem active>Follow rider</MenuItem><MenuItem>Compare</MenuItem><MenuItem danger>Remove from list</MenuItem>
      </Dropdown>
    </div>
  ),
};

export const Dialog: Story = {
  render: function DialogStory() {
    const [open, setOpen] = useState(true);
    const close = () => setOpen(false);
    return (
      <>
        <Button variant="secondary" onClick={() => setOpen(true)}>Review lineup</Button>
        <Modal open={open} onClose={close} title="Submit lineup" description="Three riders are selected for Aalborg Classic."
          footer={<Button variant="secondary" onClick={close}>Cancel</Button>}>
          <p>Leader: Ada Pedersen</p>
        </Modal>
      </>
    );
  },
};

export const TooltipPositions: Story = {
  render: () => (
    <div className="grid min-h-52 max-w-lg grid-cols-2 place-items-center gap-4">
      <Tooltip label="Riders selected for this stage" open side="bottom"><Button variant="secondary">Lineup</Button></Tooltip>
      <Tooltip label="Points awarded for finishing position" dismissOnEscape><Button variant="secondary">Points</Button></Tooltip>
    </div>
  ),
};

export const RiderHoverCard: Story = {
  render: function RiderHoverCardStory() {
    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    const [open, setOpen] = useState(true);
    const [sheet, setSheet] = useState(false);
    useLayoutEffect(() => {
      const narrow = matchMedia("(max-width: 640px)");
      const update = () => setSheet(narrow.matches);
      update();
      narrow.addEventListener("change", update);
      return () => narrow.removeEventListener("change", update);
    }, []);
    return (
      <div ref={setAnchor} className="inline-block">
        <Button variant="secondary" onClick={() => setOpen(true)}>Ada Pedersen</Button>
        {anchor && open && <RiderCardOverlay
          riderId={CATALOG_RIDERS.plain.id} anchor={anchor} variant={sheet ? "sheet" : "popover"} pinned
          onClose={() => setOpen(false)} />}
      </div>
    );
  },
};

export const MobileNavigation: Story = {
  render: () => (
    <main>
      <h1 className="text-xl font-semibold">Dashboard</h1>
      <MobileQuickNav unread={3} />
    </main>
  ),
};