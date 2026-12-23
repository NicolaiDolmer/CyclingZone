// #5519: typede indgange til de kit-primitiver trup-siderne bruger.
//
// Primitiverne i components/ui er .jsx uden egne typer (hard rule 31 gælder kun
// NYE filer). Uden typer udleder TS deres props af default-VÆRDIERNE, så helt
// lovlige kald afvises (fx `rowProps = null` gør en funktion ulovlig). Samme
// greb som GraduationDayPage.tsx: kontrakten skrives ned her, læst direkte af
// DataTable.jsx, EmptyState.jsx, ErrorState.jsx, PageHeader.jsx, Tabs.jsx og
// RiderLink.jsx, og castes ét sted.
import type { ComponentProps, ElementType, ReactNode } from "react";
import type TableTitleBar from "../ui/TableTitleBar.tsx";
import type { TitleBarColumns } from "../ui/tableTitleBar.ts";
import {
  DataTable as DataTableJs,
  EmptyState as EmptyStateJs,
  ErrorState as ErrorStateJs,
  PageHeader as PageHeaderJs,
  Tabs as TabsJs,
  TabList as TabListJs,
  Tab as TabJs,
  Segmented as SegmentedJs,
  Select as SelectJs,
  SectionHeader as SectionHeaderJs,
} from "../ui/index.js";
import { SectionAction as SectionActionJs } from "../ui/Section.jsx";
import RiderLinkJs from "../RiderLink.jsx";
import TeamLinkJs from "../TeamLink.jsx";
import RiderBadgesJs from "../rider/RiderBadges.jsx";
import { WithBestRole as WithBestRoleJs } from "../rider/BestRoleTag.jsx";

export interface DataTableColumn<Row> {
  key: string;
  header: ReactNode;
  render: (row: Row) => ReactNode;
  /** #5383/#8554: mobilens korte navneform (DataTable.jsx renderStickyCell), kun for sticky-kolonnen. */
  renderShort?: (row: Row) => ReactNode;
  sortKey?: string;
  numeric?: boolean;
  compact?: boolean;
  tight?: boolean | "matrix"; // "matrix": evne-matrixen (TASTE-tabel, ejer 4/12)
  sticky?: boolean;
  fold?: boolean;
  foldValue?: (row: Row) => string;
  mobileLabel?: string;
}

export interface DataTableProps<Row> {
  columns: DataTableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row, index: number) => string;
  rowProps?: (row: Row) => Record<string, unknown>;
  sort?: string | null;
  sortDir?: "asc" | "desc";
  onSort?: (key: string) => void;
  count?: ReactNode;
  label?: string;
  dense?: boolean;
  mobileDefaults?: string[];
  empty?: ReactNode;
  toolbar?: ReactNode;
  titleBar?: ComponentProps<typeof TableTitleBar> | ((columns: TitleBarColumns | null) => ReactNode);
  "data-sort-exempt"?: string;
  // #8278: visnings-tilstand (Overblik/Evner); toolbar på desktop, chip-række på mobil.
  viewModes?: { label: string; value: string; onChange: (next: string) => void; options: { value: string; label: ReactNode; title?: string; disabled?: boolean }[] };
}

interface EmptyStateProps { icon?: ReactNode; title: ReactNode; description?: ReactNode; action: ReactNode; className?: string }
interface ErrorStateProps { title?: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }
interface PageHeaderProps { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }
interface TabsProps { value: string; onChange: (next: string) => void; className?: string; children: ReactNode }
interface TabListProps { label: string; className?: string; children: ReactNode }
interface TabProps { value: string; className?: string; children: ReactNode }
interface RiderLinkProps { id: string; className?: string; stopPropagation?: boolean; "aria-label"?: string; children: ReactNode }
interface WithBestRoleProps { rider: object; children: ReactNode }
// #5631: Segmented.jsx (kolonne-tilstand), Select.jsx (trup-/gruppevælger) og
// RiderBadges.jsx (status-kolonnen), læst direkte fra filerne.
interface SegmentedOption { value: string; label: ReactNode; title?: string; disabled?: boolean }
interface SegmentedProps { label: string; value: string; onChange: (next: string) => void; options: SegmentedOption[]; className?: string }
interface SelectProps {
  size?: "sm" | "md";
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
  id?: string;
}
// #8931: Section.jsx (overskrift med handling) og TeamLink.jsx, læst direkte fra filerne.
interface SectionHeaderProps { title: ReactNode; action?: ReactNode; meta?: ReactNode; className?: string }
interface SectionActionProps { as?: ElementType; to?: string; className?: string; children: ReactNode }
interface TeamLinkProps { id: string; className?: string; tab?: string; children: ReactNode }
interface RiderBadgesProps { badges: Array<string | false | null | undefined> }

export const DataTable = DataTableJs as unknown as <Row>(props: DataTableProps<Row>) => ReactNode;
export const EmptyState = EmptyStateJs as unknown as (props: EmptyStateProps) => ReactNode;
export const ErrorState = ErrorStateJs as unknown as (props: ErrorStateProps) => ReactNode;
export const PageHeader = PageHeaderJs as unknown as (props: PageHeaderProps) => ReactNode;
export const Tabs = TabsJs as unknown as (props: TabsProps) => ReactNode;
export const TabList = TabListJs as unknown as (props: TabListProps) => ReactNode;
export const Tab = TabJs as unknown as (props: TabProps) => ReactNode;
export const RiderLink = RiderLinkJs as unknown as (props: RiderLinkProps) => ReactNode;
export const WithBestRole = WithBestRoleJs as unknown as (props: WithBestRoleProps) => ReactNode;
export const Segmented = SegmentedJs as unknown as (props: SegmentedProps) => ReactNode;
export const Select = SelectJs as unknown as (props: SelectProps) => ReactNode;
export const RiderBadges = RiderBadgesJs as unknown as (props: RiderBadgesProps) => ReactNode;
export const SectionHeader = SectionHeaderJs as unknown as (props: SectionHeaderProps) => ReactNode;
export const SectionAction = SectionActionJs as unknown as (props: SectionActionProps) => ReactNode;
export const TeamLink = TeamLinkJs as unknown as (props: TeamLinkProps) => ReactNode;
