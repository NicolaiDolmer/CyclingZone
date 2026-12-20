// #9329 · Målebænk for tabellerne: samme 3.200 opdigtede ryttere og samme 25 kolonner i den
// nuværende tabel, TanStack-tabellen fra #9074 og den færdige tabel. Uden for "TASTE/", så
// kataloget ikke tager billeder af den. Måles med tests/storybook/table-perf.mjs.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useMemo, useState } from "react";
import NationCell from "../../src/components/rider/NationCell";
import RiderNameCell from "../../src/components/rider/RiderNameCell";
import AbilityValue from "../../src/components/ui/AbilityValue";
import { DataTable } from "../../src/components/ui";
import { StandardDataTable } from "../../src/components/ui/dataTable/StandardDataTable";
import { TanstackDataTable } from "../../src/components/ui/dataTable/TanstackDataTable";

const ABILITIES = Array.from({ length: 15 }, (_, i) => `ability_${i + 1}`);
const NATIONS = ["dk", "fr", "es", "nl", "be", "no"];

const makeRows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `rider-${i}`,
    firstname: "Test",
    lastname: `Rytter ${i}`,
    nation: NATIONS[i % NATIONS.length],
    team: `Hold ${i % 140}`,
    age: 18 + (i % 19),
    rating: 20 + ((i * 37) % 70),
    value: 4_000_000 - ((i * 7919) % 3_900_000),
    salary: 5_000 + ((i * 613) % 90_000),
    wins: (i * 13) % 40,
    points: (i * 911) % 5_000,
    races: i % 60,
    ...Object.fromEntries(ABILITIES.map((key, n) => [key, 20 + ((i * 7 + n * 11) % 70)])),
  })) as Record<string, any>[];

const number = (key: string, label: string, slot?: string) => ({
  key, slot, sheetLabel: label, header: label, sortKey: key, numeric: true, render: (r: Record<string, any>) => r[key].toLocaleString("da-DK"),
});

const COLUMNS: any[] = [
  { key: "nation", slot: "nation", sheetLabel: "Nation", header: "Nation", mobileLead: true, render: (r: any) => <NationCell code={r.nation} flagOnly /> },
  { key: "name", slot: "name", sheetLabel: "Rytter", header: "Rytter", sticky: true, sortKey: "lastname", render: (r: any) => <RiderNameCell id={r.id} firstname={r.firstname} lastname={r.lastname} /> },
  number("rating", "Rating", "rating"),
  number("age", "Alder", "age"),
  number("value", "Værdi", "value"),
  number("salary", "Løn", "salary"),
  { key: "team", sheetLabel: "Hold", header: "Hold", sortKey: "team" },
  number("wins", "Sejre"),
  number("points", "Point"),
  number("races", "Løbsdage"),
  ...ABILITIES.map((key, i) => ({
    key, slot: "abilities", sheetLabel: `Evne ${i + 1}`, header: `E${i + 1}`, sortKey: key, numeric: true, tight: "matrix", render: (r: any) => <AbilityValue value={r[key]} />,
  })),
];

const ENGINES = { old: DataTable, tanstack: TanstackDataTable, standard: StandardDataTable } as Record<string, any>;

function PerfTable({ engine, rows: count }: { engine: string; rows: number }) {
  const rows = useMemo(() => makeRows(count), [count]);
  const [sort, setSort] = useState("rating");
  const [dir, setDir] = useState("desc");
  const sorted = useMemo(
    () => [...rows].sort((a, b) => (a[sort] < b[sort] ? -1 : a[sort] > b[sort] ? 1 : 0) * (dir === "desc" ? -1 : 1)),
    [rows, sort, dir],
  );
  const Table = ENGINES[engine];
  return (
    <div data-perf-sort={`${sort}:${dir}`}>
      <Table
        tableId="rider_rankings"
        label="Måling"
        columns={COLUMNS}
        rows={sorted}
        rowKey={(r: any) => r.id}
        mobileDefaults={["rating", "age"]}
        sort={sort}
        sortDir={dir}
        onSort={(key: string) => {
          setDir(key === sort && dir === "desc" ? "asc" : "desc");
          setSort(key);
        }}
        titleBar={engine === "standard" ? {} : undefined}
      />
    </div>
  );
}

const meta = { title: "Perf/Table", component: PerfTable, args: { engine: "standard", rows: 3200 } } satisfies Meta<typeof PerfTable>;
export default meta;
export const Rows: StoryObj<typeof meta> = {};
