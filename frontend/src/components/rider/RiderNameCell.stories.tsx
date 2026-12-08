import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ComponentType, ReactNode } from "react";
import RiderNameCellJsx from "./RiderNameCell.jsx";
import { CATALOG_RIDERS } from "../../../.storybook/mocks/catalogData.ts";

// TASTE-katalog (#9065, komponent 2): navnecellen. Navnet er et link; trøje og
// talentmærke står til højre på samme linje (P12). Status står aldrig i
// navnecellen, men i sin egen kolonne (ejer 3/12, 01c), så kataloget viser ingen.
// Trøjer og mærker kommer fra katalogets faste testdata, aldrig fra databasen.

// Komponenten er JSX uden typer; her står de props, kataloget viser.
type RiderNameCellProps = {
  id: string;
  firstname?: string;
  lastname?: string;
  name?: string;
  stopPropagation?: boolean;
  className?: string;
  wrap?: boolean;
  children?: ReactNode;
};
const RiderNameCell = RiderNameCellJsx as unknown as ComponentType<RiderNameCellProps>;
const meta = {
  title: "TASTE/RiderNameCell",
  component: RiderNameCell,
  args: { ...CATALOG_RIDERS.plain },
} satisfies Meta<typeof RiderNameCell>;

export default meta;
type Story = StoryObj<typeof meta>;

function Row({ label, children, width }: { label: string; children: ReactNode; width?: number }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-center gap-4 border-b border-cz-border py-2 max-sm:grid-cols-1 max-sm:gap-1">
      <span className="text-2xs text-cz-3">{label}</span>
      <div style={width ? { width } : undefined} className="min-w-0">{children}</div>
    </div>
  );
}

export const Playground: Story = {};

/** Fuldt navn og den korte form (#5383): skærmlæseren hører altid det fulde navn. */
export const Names: Story = {
  render: () => (
    <div className="max-w-2xl">
      <Row label="Full name"><RiderNameCell {...CATALOG_RIDERS.plain} /></Row>
      <Row label="Short form"><RiderNameCell {...CATALOG_RIDERS.plain} name="A. Pedersen" /></Row>
      <Row label="Long, no room" width={180}><RiderNameCell {...CATALOG_RIDERS.long} /></Row>
      <Row label="Long, wrap" width={180}><RiderNameCell {...CATALOG_RIDERS.long} wrap /></Row>
    </div>
  ),
};

/** Trøjer og talentmærker står til højre for navnet og krymper aldrig. */
export const Marks: Story = {
  render: () => (
    <div className="max-w-2xl">
      <Row label="World champion"><RiderNameCell {...CATALOG_RIDERS.world} /></Row>
      <Row label="National champion"><RiderNameCell {...CATALOG_RIDERS.national} /></Row>
      <Row label="Top talent"><RiderNameCell {...CATALOG_RIDERS.talent} /></Row>
      <Row label="Next generation"><RiderNameCell {...CATALOG_RIDERS.nextGen} /></Row>
      <Row label="Jersey and talent"><RiderNameCell {...CATALOG_RIDERS.both} /></Row>
    </div>
  ),
};

/** Mobilens navnecelle i DataTable (D-047): mærkerne bliver på navnets linje. */
export const MobileNameStack: Story = {
  render: () => (
    <div className="max-w-[340px] divide-y divide-cz-border border-y border-cz-border">
      {[CATALOG_RIDERS.plain, CATALOG_RIDERS.both, CATALOG_RIDERS.long].map((r) => (
        <div key={r.id} data-name-stack="" className="flex min-w-0 flex-col gap-0.5 px-2 py-2">
          <RiderNameCell {...r} wrap />
        </div>
      ))}
    </div>
  ),
};
