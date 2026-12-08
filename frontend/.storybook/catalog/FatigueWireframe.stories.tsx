import type { Meta, StoryObj } from "@storybook/react-vite";
import { useTranslation } from "react-i18next";
import { CATALOG_RIDERS } from "../mocks/catalogData";
import RiderNameCell from "../../src/components/rider/RiderNameCell";
import { Table, Td, Th, Tr } from "../../src/components/ui";
import { FATIGUE_RING_ZONES } from "./fatigueTokens";

const meta = { title: "TASTE/Wireframes/Fatigue" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const examples = [
  { rider: CATALOG_RIDERS.plain, value: 0 },
  { rider: CATALOG_RIDERS.national, value: 39 },
  { rider: CATALOG_RIDERS.talent, value: 40 },
  { rider: CATALOG_RIDERS.both, value: 69 },
  { rider: CATALOG_RIDERS.world, value: 70 },
  { rider: CATALOG_RIDERS.nextGen, value: 100 },
  { rider: CATALOG_RIDERS.long, value: null },
];

function FatigueExample({ after }: { after: boolean }) {
  const { t } = useTranslation("common");
  const label = t("riderHoverCard.fatigue", { defaultValue: "Fatigue now" });
  return (
    <div className="mx-auto max-w-lg">
      <Table aria-label={label} className="w-full table-fixed">
        <thead><Tr><Th>Rider</Th><Th numeric className="w-28">{label}</Th></Tr></thead>
        <tbody>
          {examples.map(({ rider, value }) => (
            <Tr key={rider.id}>
              <Td><RiderNameCell {...rider} wrap /></Td>
              <Td numeric>{after ? <FatigueCircle value={value} label={label} /> : <FatigueBar value={value} />}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

// Before: the bar treatment in RiderTrainingTab. Its markup is kept local to the catalog.
function FatigueBar({ value }: { value: number | null }) {
  return (
    <span className="flex items-center justify-end gap-2">
      <span className="relative h-1.5 w-16 rounded-full bg-cz-subtle" aria-hidden="true">
        <span className="absolute inset-y-0 left-0 rounded-full bg-cz-warning/80" style={{ width: `${value ?? 0}%` }} />
      </span>
      <span className="w-6 text-right tabular-nums">{value ?? "—"}</span>
    </span>
  );
}

// #8325. The arc and visible number convey magnitude independently of color.
function FatigueCircle({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span>—</span>;
  const { green, yellow, red } = FATIGUE_RING_ZONES;
  const stroke = value >= red.start ? red.color : value >= yellow.start ? yellow.color : green.color;
  const numberSize = value >= 100 ? "text-3xs" : "text-2xs";

  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
      className={`relative inline-grid size-10 place-items-center align-middle font-data tabular-nums ${numberSize}`}>
      <svg viewBox="0 0 40 40" className="absolute inset-0 size-full -rotate-90" aria-hidden="true">
        <circle cx="20" cy="20" r="17" stroke="currentColor" fill="none" strokeWidth="3" className="text-cz-border-strong" />
        <circle cx="20" cy="20" r="17" stroke={stroke} fill="none" strokeWidth="3" pathLength="100" strokeDasharray={`${value} 100`} />
      </svg>
      {value}
    </span>
  );
}

export const Before: Story = { render: () => <FatigueExample after={false} /> };
export const After: Story = { render: () => <FatigueExample after /> };
