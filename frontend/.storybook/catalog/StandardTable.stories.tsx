// #9329 · Det fælles tabelfundament med ejerens valg 17/12 på opdigtede data: placeringen i
// sin egen kolonne (ranglister), Status for sig (auktioner) og telefonens skifter mellem
// visninger. Siderne selv skifter i deres egne PR'er; her ses og prøves, at fundamentet bærer det.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import NationCell from "../../src/components/rider/NationCell";
import RiderNameCell from "../../src/components/rider/RiderNameCell";
import AbilityValue from "../../src/components/ui/AbilityValue";
import { ZonePill } from "../../src/components/ui";
import { StandardDataTable, type StandardColumn } from "../../src/components/ui/dataTable/StandardDataTable";

const meta = { title: "TASTE/Standard table", parameters: { pageTemplate: true } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
type Row = Record<string, any>;

const amount = (value: number) => value.toLocaleString("da-DK");
const number = (key: string, label: string, extra: Partial<StandardColumn> = {}): StandardColumn => ({
  key, sheetLabel: label, header: label, sortKey: key, numeric: true, render: (r: Row) => amount(r[key]), ...extra,
});

const nation: StandardColumn = { key: "nation", slot: "nation", sheetLabel: "Nation", header: "Nation", render: (r: Row) => <NationCell code={r.nation} flagOnly /> };
const riderName: StandardColumn = {
  key: "name", slot: "name", sheetLabel: "Name", header: "Name", sortKey: "lastname",
  render: (r: Row, _i: number, ctx) => <RiderNameCell id={r.id} firstname={r.firstname} lastname={r.lastname} nameOnly={ctx.form !== "table"} />,
};
const rating: StandardColumn = { key: "rating", slot: "rating", sheetLabel: "Rating", header: "Rating", sortKey: "rating", numeric: true, render: (r: Row) => <AbilityValue value={r.rating} /> };

const RIDERS: Row[] = [
  ["Alfa", "Testesen", "dk", 63, 812_400, "leading"],
  ["Bravo", "Prøvdahl", "fr", 58, 644_900, "outbid"],
  ["Charlie", "van der Testenberghe", "nl", 55, 421_750, "leading"],
  ["Delta", "Eksempelgaard", "es", 51, 305_200, ""],
  ["Echo", "Demo", "be", 49, 268_300, "outbid"],
].map(([firstname, lastname, code, score, value, bid], i) => ({ id: `r${i}`, firstname, lastname, nation: code, rating: score, value, bid, climbing: 40 + i * 6, sprint: 70 - i * 5, stamina: 52 + i * 3 }));

const TEAMS: Row[] = ["Test Cycling", "Demo Racing", "Sample Wheels", "Example Riders", "Trial Team"].map((name, i) => ({
  id: `t${i}`, place: i + 1, change: [2, 0, -1, 3, -4][i], team: name, wins: 14 - i * 2, points: 12_480 - i * 1_310,
}));

const Page = ({ children }: { children: ReactNode }) => <main className="px-4 pt-4 pb-10 md:px-8">{children}</main>;

/** Sorterer som en side gør det, så aria-sort og pilen kan ses. */
function Sorted({ rows, start, columns, ...props }: { rows: Row[]; start: [string, string]; columns: StandardColumn[]; [key: string]: any }) {
  const [[sort, dir], setSort] = useState(start);
  const sorted = [...rows].sort((a, b) => (a[sort] < b[sort] ? -1 : a[sort] > b[sort] ? 1 : 0) * (dir === "desc" ? -1 : 1));
  return (
    <StandardDataTable
      tableId="catalog"
      label="Table"
      titleBar={{}}
      {...props}
      columns={columns}
      rows={sorted}
      rowKey={(r: Row) => r.id}
      sort={sort}
      sortDir={dir}
      onSort={(key: string) => setSort([key, key === sort && dir === "desc" ? "asc" : "desc"])}
    />
  );
}

export const Ranking: Story = {
  render: () => (
    <Page>
      <Sorted
        rows={TEAMS}
        start={["place", "asc"]}
        columns={[
          number("points", "Points"),
          number("wins", "Wins"),
          { key: "change", slot: "rank_change", sheetLabel: "Change", header: "Change", sortKey: "change", numeric: true, render: (r: Row) => (r.change > 0 ? `+${r.change}` : r.change) },
          { key: "team", slot: "name", sheetLabel: "Team", header: "Team", sortKey: "team" },
          number("place", "Place", { slot: "rank" }),
        ]}
      />
    </Page>
  ),
};

const bidStatus = (r: Row) => (r.bid ? <ZonePill tone={r.bid === "leading" ? "success" : "danger"}>{r.bid === "leading" ? "You lead" : "Outbid"}</ZonePill> : null);

export const Auctions: Story = {
  render: () => (
    <Page>
      <Sorted
        rows={RIDERS}
        start={["value", "desc"]}
        phoneDefaults={["rating", "value"]}
        columns={[
          nation, riderName, rating,
          // Telefonen: mærket står under beløbet, så Rating beholder sin plads.
          number("value", "Highest bid", {
            slot: "value",
            render: (r: Row, _i: number, ctx) =>
              ctx.form === "phone" ? <span className="flex flex-col items-end gap-0.5 leading-tight">{amount(r.value)}{bidStatus(r)}</span> : amount(r.value),
          }),
          { key: "bid", slot: "status", sheetLabel: "Status", header: "Status", sortKey: "bid", phoneColumn: false, render: bidStatus },
        ]}
      />
    </Page>
  ),
};

const OVERVIEW = ["value", "bid"];
const ABILITIES = ["climbing", "sprint", "stamina"];

function SquadTable() {
  const [view, setView] = useState("overview");
  const options = [{ value: "overview", label: "Overview" }, { value: "abilities", label: "Abilities" }];
  return (
    <Page>
      <Sorted
        rows={RIDERS}
        start={["rating", "desc"]}
        titleBar={{ view: { label: "View", value: view, onChange: setView, options } }}
        viewHidden={view === "overview" ? ABILITIES : OVERVIEW}
        columns={[
          nation, riderName, rating,
          number("value", "Value", { slot: "value" }),
          { key: "bid", slot: "status", sheetLabel: "Status", header: "Status", render: bidStatus },
          ...ABILITIES.map((key) => ({
            key, slot: "abilities" as const, sheetLabel: key[0].toUpperCase() + key.slice(1), header: key[0].toUpperCase() + key.slice(1),
            sortKey: key, numeric: true, render: (r: Row) => <AbilityValue value={r[key]} />,
          })),
        ]}
      />
    </Page>
  );
}

export const Squad: Story = { render: () => <SquadTable /> };
