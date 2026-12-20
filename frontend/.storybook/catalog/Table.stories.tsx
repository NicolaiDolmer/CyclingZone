import type { Meta, StoryObj } from "@storybook/react-vite";
import { useId, useState } from "react";
import { CATALOG_RIDERS } from "../mocks/catalogData";
import { Flag } from "../../src/components/Flag";
import NationCell from "../../src/components/rider/NationCell";
import RiderNameCell from "../../src/components/rider/RiderNameCell";
import TeamCell from "../../src/components/rider/TeamCell";
import AbilityValue from "../../src/components/ui/AbilityValue";
import SortableTh from "../../src/components/ui/SortableTh";
import { CategoryTag, Checkbox, DataTable, FilterBar, JerseyDot, Segmented, Table, Td, Th, Tr, ZonePill } from "../../src/components/ui";
import { TanstackDataTable } from "../../src/components/ui/dataTable/TanstackDataTable";

const meta = { title: "TASTE/Table", excludeStories: ["RiderTable"] } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const roster = [
  { ...CATALOG_RIDERS.plain, nation: "DK", age: 24, rating: 67, status: "Active" },
  { ...CATALOG_RIDERS.both, nation: "BE", age: 21, rating: 62, status: "Listed" },
  { ...CATALOG_RIDERS.long, nation: "ES", age: 27, rating: 73, status: "Active" },
];

export function RiderTable({ empty = false, dense = false }) {
  const filterId = useId();
  const [sort, setSort] = useState("rating");
  const [descending, setDescending] = useState(true);
  const [search, setSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [view, setView] = useState("overview");
  const rows = empty ? [] : roster.filter((rider) =>
    (!activeOnly || rider.status === "Active")
    && `${rider.firstname} ${rider.lastname}`.toLowerCase().includes(search.toLowerCase()),
  ).sort((a, b) => {
    const difference = sort === "age" ? a.age - b.age : a.rating - b.rating;
    return descending ? -difference : difference;
  });

  const columns = [
    { key: "nation", header: "Nation", mobileLead: true, render: (r: typeof roster[number]) => <NationCell code={r.nation} flagOnly /> },
    { key: "name", header: "Rider", sticky: true, render: (r: typeof roster[number]) => <RiderNameCell {...r} /> },
    { key: "age", header: "Age", numeric: true, mobilePinned: true, sortKey: "age" },
    { key: "rating", header: "Rating", numeric: true, sortKey: "rating", render: (r: typeof roster[number]) => <AbilityValue value={r.rating} /> },
    { key: "status", header: "Status", mobilePinned: true, render: (r: typeof roster[number]) => <ZonePill>{r.status}</ZonePill> },
  ];

  return (
    <div className="space-y-4">
      <FilterBar
        search={{ value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value), placeholder: "Search riders" }}
        meta={`${rows.length} riders`}
      >
        <Checkbox id={filterId} label="Active riders" checked={activeOnly} onChange={(event) => setActiveOnly(event.target.checked)} />
      </FilterBar>
      <DataTable
        label="Riders"
        rowKey={(r: typeof roster[number]) => r.id}
        columns={view === "overview" ? columns : columns.filter(({ key }) => key !== "status")}
        rows={rows}
        dense={dense} mobileColumnCount={1}
        sort={sort}
        sortDir={descending ? "desc" : "asc"}
        onSort={(key: string) => {
          setDescending(key === sort ? !descending : true);
          setSort(key);
        }}
        empty="No riders found."
        toolbar={<Segmented label="Table view" value={view} onChange={setView} options={[
          { value: "overview", label: "Overview" }, { value: "ratings", label: "Ratings" },
        ]} />}
      />
    </div>
  );
}

export const Riders: Story = { render: () => <RiderTable /> };
export const Dense: Story = { render: () => <RiderTable dense /> };
export const Empty: Story = { render: () => <RiderTable empty /> };

// #9447: sumlinjen er en valgfri del af tabellen (summaryLabel + kolonnens summary).
const squad = Array.from({ length: 160 }, (_, i) => ({
  ...roster[i % roster.length],
  id: `catalog-squad-${i}`,
  age: 19 + (i % 12),
  value: 120_000 + i * 18_250,
  salary: 4_000 + i * 310,
}));
type SquadRow = typeof squad[number];
const amount = (value: number) => `${value.toLocaleString("en-GB")} CZ$`;
const sum = (rows: SquadRow[], key: "value" | "salary") => amount(rows.reduce((total, r) => total + r[key], 0));

// Kolonnesæt, der presser sumlinjen (tests/storybook/catalog.spec.ts): "lead" = flag og
// alder fast om navnet, "four" = fire tal i 13 px, "wide" = Mit holds antal kolonner.
type SummaryLayout = "standard" | "lead" | "four" | "wide";
// `count` over 100 giver den virtualiserede krop, `total: false` den samme tabel uden sumlinje.
interface SummaryArgs { layout: SummaryLayout; count: number; label: "short" | "long"; total: boolean }
const SUMMARY_ARGS: SummaryArgs = { layout: "standard", count: 24, label: "short", total: true };

function SummaryTable({ engine: Engine, layout, count, label, total: withTotal }: { engine: typeof TanstackDataTable } & SummaryArgs) {
  const [onlyListed, setOnlyListed] = useState(false);
  const squadRows = squad.slice(0, count);
  const rows = onlyListed ? squadRows.filter((r) => r.status === "Listed") : squadRows;
  const lead = layout === "lead";
  const total = (shown: SquadRow[], key: "value" | "salary") =>
    layout === "four" ? <span className="text-[13px]">{sum(shown, key)}</span> : sum(shown, key);
  const extra = layout === "wide"
    ? ["Potential", "Type", "Popularity", "Role", "Contract", "Race days", "Form", "Programme", "Next race"].map((header, i) => ({
        key: `extra-${i}`, header, compact: true, render: () => <span className="whitespace-nowrap">{i % 2 ? "Until season 4" : "Climber"}</span>,
      }))
    : [];
  return (
    <Engine
      label="Squad"
      dense
      rows={rows}
      rowKey={(r) => r.id}
      summaryLabel={withTotal ? `Total · ${rows.length} ${label === "long" ? "riders in the whole squad" : "riders"}` : null}
      mobileDefaults={layout === "four" ? ["rating", "value", "salary", "status"] : lead ? ["rating", "value", "salary"] : ["rating", "value", "status"]}
      mobileColumnCount={layout === "four" ? 4 : undefined}
      toolbar={<Checkbox id="summary-listed" label="Listed only" checked={onlyListed} onChange={(event) => setOnlyListed(event.target.checked)} />}
      columns={[
        { key: "nation", header: lead ? "" : "Nation", fold: !lead, mobileLead: lead, foldValue: (r) => r.nation, render: (r) => <NationCell code={r.nation} flagOnly={lead} /> },
        { key: "name", header: "Rider", sticky: true, render: (r) => <RiderNameCell {...r} /> },
        { key: "rating", header: "Rating", numeric: true, compact: true, render: (r) => <AbilityValue value={r.rating} /> },
        { key: "age", header: "Age", numeric: true, compact: true, fold: !lead, mobilePinned: lead, summary: (shown) => <span className="font-normal text-cz-2">{`${(shown.reduce((total, r) => total + r.age, 0) / shown.length).toFixed(1)} years`}</span> },
        { key: "value", header: "Value", numeric: true, compact: true, render: (r) => r.value.toLocaleString("en-GB"), summary: (shown) => total(shown, "value") },
        { key: "salary", header: "Salary", numeric: true, compact: true, render: (r) => r.salary.toLocaleString("en-GB"), summary: (shown) => total(shown, "salary") },
        { key: "status", header: "Status", compact: true, render: (r) => <ZonePill>{r.status}</ZonePill> },
        ...extra,
      ]}
    />
  );
}

type SummaryStory = StoryObj<SummaryArgs>;
export const Summary: SummaryStory = { args: SUMMARY_ARGS, render: (args) => <SummaryTable engine={TanstackDataTable} {...args} /> };
export const SummaryClassic: SummaryStory = { args: SUMMARY_ARGS, render: (args) => <SummaryTable engine={DataTable as unknown as typeof TanstackDataTable} {...args} /> };

export const Cells: Story = {
  render: () => (
    <Table aria-label="Rider cells">
      <thead><Tr><Th>Nation</Th><Th>Team</Th><Th>Role</Th></Tr></thead>
      <tbody>
        <Tr><Td><NationCell code="DK" /></Td><Td><TeamCell team={{ id: "catalog-team", name: "Northern Racing" }} freeLabel="Free agent" /></Td><Td><CategoryTag>Climber</CategoryTag></Td></Tr>
        <Tr><Td><Flag code="BE" squared /><Flag code="invalid" /></Td><Td><TeamCell freeLabel="Free agent" freeClassName="text-xs text-cz-2" /></Td><Td><span className="inline-flex items-center gap-1"><JerseyDot color="rgb(var(--jersey-leader-bg))" />Leader</span></Td></Tr>
      </tbody>
    </Table>
  ),
};

export const SortableHeader: Story = {
  render: function SortableHeaderStory() {
    const [sortDir, setSortDir] = useState("asc");
    return (
      <Table aria-label="Placings">
        <thead><Tr><SortableTh sortKey="position" sort="position" sortDir={sortDir} onSort={() => setSortDir(sortDir === "asc" ? "desc" : "asc")}>Position</SortableTh><Th>Rider</Th></Tr></thead>
        <tbody><Tr><Td numeric>1</Td><Td><RiderNameCell {...CATALOG_RIDERS.plain} /></Td></Tr></tbody>
      </Table>
    );
  },
};