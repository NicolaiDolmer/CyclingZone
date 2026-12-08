import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { CATALOG_RIDERS } from "../mocks/catalogData";
import { Flag } from "../../src/components/Flag";
import NationCell from "../../src/components/rider/NationCell";
import RiderNameCell from "../../src/components/rider/RiderNameCell";
import TeamCell from "../../src/components/rider/TeamCell";
import AbilityValue from "../../src/components/ui/AbilityValue";
import SortableTh from "../../src/components/ui/SortableTh";
import { CategoryTag, DataTable, FilterBar, JerseyDot, Segmented, Table, Td, Th, Tr, ZonePill } from "../../src/components/ui";

const meta = { title: "TASTE/Table", excludeStories: ["RiderTable"] } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const roster = [
  { ...CATALOG_RIDERS.plain, nation: "DK", age: 24, rating: 67, status: "Active" },
  { ...CATALOG_RIDERS.both, nation: "BE", age: 21, rating: 62, status: "Listed" },
  { ...CATALOG_RIDERS.long, nation: "ES", age: 27, rating: 73, status: "Active" },
];

export function RiderTable({ empty = false, dense = false }) {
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
      <FilterBar search={{ value: search, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearch(event.target.value), placeholder: "Search riders" }}
        meta={`${rows.length} riders`}>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={activeOnly} onChange={(event) => setActiveOnly(event.target.checked)} /> Active riders
        </label>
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