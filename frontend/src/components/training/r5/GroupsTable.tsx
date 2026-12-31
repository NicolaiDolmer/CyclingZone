// #9253 · Træningssidens Grupper som én tabel (ejerens go 23/12), bag table_training_groups_9329.
//
// Kun visning: GroupsTabV2 ejer data, dialoger og gem. Alt fra den gamle visning er her:
// ny gruppe, medlemmer, omdøb, grænse, slet, følg gruppen igen (én og alle), flyt og tilføj,
// og ugen åbnes fra gruppens navn og fra rytterens program. Rytterens navn åbner profilen (P12).
// Knappen "Tilføj til gruppe" er aldrig grå, fordi der mangler en gruppe: så åbner den "Ny gruppe".
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Button from "../../ui/Button.jsx";
import { MoreIcon, PlusIcon } from "../../ui/icons/index.jsx";
import { Menu, MenuItem, MenuTrigger, OverlayButton } from "../../ui/overlay/index.ts";
import TableTitleBar from "../../ui/TableTitleBar.tsx";
import type { TitleBarColumns } from "../../ui/tableTitleBar.ts";
import { EngineDataTable, type StandardTableEngine } from "../../ui/dataTable/EngineDataTable.tsx";
import type { StandardColumn, StandardSection } from "../../ui/dataTable/StandardDataTable.tsx";
import type { TableForm } from "../../ui/dataTable/standardStyles.ts";
import NationCell from "../../rider/NationCell.jsx";
import RiderNameCell from "../../rider/RiderNameCell.jsx";
import { groupsTableSections, sortGroupsRows, type GroupsSortKey, type GroupsTableRider, type GroupsTableRow, type SortDir } from "./groupsTableModel.ts";
import type { GroupMenuAction, Library, Subject } from "./programR5Model.ts";

// Knapper i tabellen: 26 px med mus. På telefonen er de 32 px at se på og 44 px at trykke på.
const ROW_BUTTON = "h-[26px] py-0! px-2.5! whitespace-nowrap pointer-coarse:h-auto";
const PHONE_BUTTON = "relative h-8 min-h-8! px-2! py-0! whitespace-nowrap after:absolute after:inset-x-0 after:-inset-y-[7px]";
const buttonSize = (form: TableForm) => (form === "phone" ? PHONE_BUTTON : ROW_BUTTON);
// Tekst, man kan trykke på: hele rækkens højde på telefonen.
const textButton = (form: TableForm) => (form === "phone" ? "min-h-11 leading-tight" : "h-[26px] whitespace-nowrap pointer-coarse:min-h-11");
// Under denne bredde af rammen bruges telefonens form, så knapperne aldrig ligger uden for den.
const TABLE_MIN_PX = 680;
// Et hak mindre tekst, før en kolonne må vige.
const phoneText = (fit: number) => (fit > 0 ? "text-[11px]" : "text-xs");
const FOLLOW = "inline-flex items-center text-start font-medium text-cz-accent-t hover:underline disabled:opacity-50";

export interface GroupsTableProps {
  engine: StandardTableEngine;
  riders: readonly GroupsTableRider[];
  library: Library;
  hasFixedChoice: (riderId: string) => boolean;
  programLabel: (key: string | null) => string;
  menuActions: readonly GroupMenuAction[];
  /** Så mange i gruppen har egen plan (0 = knappen vises ikke). */
  followAllCount: (groupId: string) => number;
  busy: boolean;
  onOpenWeek: (subject: Subject) => void;
  onNewGroup: () => void;
  onMembers: (groupId: string) => void;
  onGroupAction: (groupId: string, action: GroupMenuAction) => void;
  onFollowAgain: (subject: Subject) => void;
  onMove: (riderId: string, add: boolean) => void;
}

export default function GroupsTable({
  engine, riders, library, hasFixedChoice, programLabel, menuActions, followAllCount, busy,
  onOpenWeek, onNewGroup, onMembers, onGroupAction, onFollowAgain, onMove,
}: GroupsTableProps) {
  const { t, i18n } = useTranslation("training");
  const { t: tR5 } = useTranslation("trainingR5");
  const tTypes = useTranslation("riderTypes").t;
  const lang = i18n.language;
  const [sort, setSort] = useState<GroupsSortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const typeText = (row: GroupsTableRow) => (row.type ? tTypes(`types.${row.type}`) : "");
  const programText = (row: GroupsTableRow) => {
    if (row.plan === "own") return tR5("programR5.ownPlan", { name: programLabel(row.programKey) });
    return tR5(`programW1.groups.${row.plan === "fixed" ? "fixedChoice" : row.plan}`);
  };
  const parts = useMemo(() => groupsTableSections(library, riders, hasFixedChoice), [library, riders, hasFixedChoice]);
  const sorted = parts.map((part) => ({ ...part, rows: sortGroupsRows(part.rows, sort, sortDir, { type: typeText, program: programText }, lang) }));
  const rows = sorted.flatMap((part) => part.rows);
  const hasGroups = library.groups.length > 0;

  const onSort = (key: string) => {
    if (key === sort) setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    else { setSort(key as GroupsSortKey); setSortDir("asc"); }
  };

  const columns: StandardColumn[] = [
    // Flaget hører til navnet: overskriften "Rytter" dækker begge, som på tegningen.
    { key: "nation", slot: "nation", sheetLabel: tR5("programW1.groups.nation"), render: (r: GroupsTableRow) => <NationCell code={r.nation} flagOnly /> },
    {
      key: "name", slot: "name", sheetLabel: tR5("programW1.col.rider"), header: tR5("programW1.col.rider"), sortKey: "name",
      render: (r: GroupsTableRow, _index, { form, fit }) => {
        const phone = form === "phone";
        const link = (
          <RiderNameCell id={r.id} firstname={r.firstname} lastname={r.lastname} nameOnly
            className={`${fit === 3 ? "text-[13px]" : "text-sm"} font-normal text-cz-1 transition-colors hover:text-cz-accent-t ${phone ? "after:absolute after:inset-0" : ""}`} />
        );
        // Telefonen: hele feltet er trykfladen, ikke kun bogstaverne.
        return phone ? (
          <span className="relative flex min-h-[43px] flex-col justify-center">
            <span data-name-line="">{link}</span>
            {/* Er der ikke plads til kolonnen Type, står typen her, så den aldrig mangler. */}
            {fit >= 2 && <span className="text-xs text-cz-2">{typeText(r)}</span>}
          </span>
        ) : link;
      },
    },
    {
      key: "type", slot: "type", sheetLabel: tR5("programW1.groups.type"), header: tR5("programW1.groups.type"), sortKey: "type",
      // Tekst brydes kun mellem ord (Safari kan ikke dele danske ord med bindestreg).
      render: (r: GroupsTableRow, _index, { form, fit }) => (
        <span lang={lang} className={`text-cz-2 ${form === "phone" ? `block leading-tight ${phoneText(fit)}` : "inline-block text-[13px] @min-[760px]:min-w-32 @max-[840px]:max-w-32 @max-[840px]:leading-tight @max-[840px]:whitespace-normal"}`}>{typeText(r)}</span>
      ),
    },
    {
      key: "program", sheetLabel: tR5("programW1.col.program"), header: tR5("programW1.col.program"), sortKey: "program", phoneAlways: true, locked: true, // herfra åbnes ugen, og rytteren følger gruppen igen
      render: (r: GroupsTableRow, _index, { form, fit }) => (
        <span lang={lang} className={form === "phone" ? `flex flex-col items-start ${fit === 3 ? "w-[46px] hyphens-auto wrap-anywhere" : fit === 0 ? "min-w-[76px]" : fit === 1 ? "min-w-[66px]" : ""}` : "inline-flex flex-col items-start @min-[760px]:min-w-60 @min-[840px]:flex-row @min-[840px]:items-center @min-[840px]:gap-3"}>
          <button type="button" onClick={() => onOpenWeek({ kind: "rider", id: r.id })} title={tR5("programW1.openWeek", { name: r.name })}
            aria-label={`${programText(r)}. ${tR5("programW1.openWeek", { name: r.name })}`}
            className={`${textButton(form)} inline-flex items-center text-start text-cz-1 hover:underline ${form === "phone" ? `w-full ${phoneText(fit)}` : "text-[13px]"}`}
            data-testid="groups-v2-open-week">
            {programText(r)}
          </button>
          {r.plan === "own" && r.groupId && (
            <button type="button" disabled={busy} onClick={() => onFollowAgain({ kind: "rider", id: r.id })}
              className={`${FOLLOW} ${textButton(form)} ${phoneText(fit)}`} data-testid="groups-v2-follow-again">
              {tR5("programR5.manage.followAgain")}
            </button>
          )}
        </span>
      ),
    },
    {
      key: "group", sheetLabel: tR5("programW1.col.group"), header: tR5("programW1.col.group"), alignEnd: true, phoneAlways: true, locked: true,
      render: (r: GroupsTableRow, _index, { form, fit }) => {
        const add = r.groupId == null;
        const full = tR5(add ? "programR5.manage.addToGroup" : "programR5.manage.moveToGroup");
        return (
          <Button variant="secondary" size="sm" className={`${buttonSize(form)} ${fit === 3 ? "px-1! text-[11px]" : fit > 0 ? "px-1.5!" : ""}`} disabled={busy} onClick={() => onMove(r.id, add)}
            aria-label={`${full}: ${r.name}`} data-testid="groups-v2-move">
            {form === "phone" ? tR5(add ? "programW1.groups.add" : "programW1.groups.move") : full}
          </Button>
        );
      },
    },
  ];

  const sections: StandardSection[] | null = hasGroups ? sorted.map((part) => {
    const group = part.groupId ? library.groups.find((g) => g.id === part.groupId) : null;
    const name = group?.name ?? tR5("programW1.groups.withoutGroup");
    const id = part.groupId;
    const count = t("groups.count", { n: part.rows.length });
    const followAll = id ? followAllCount(id) : 0;
    const followButton = (form: TableForm): ReactNode => id && followAll > 0 ? (
      <button type="button" disabled={busy} onClick={() => onFollowAgain({ kind: "group", id })}
        className={`${FOLLOW} ${textButton(form)} text-xs`} data-testid="groups-v2-follow-all">
        {tR5("programR5.manage.followAgainAll", { n: followAll })}
      </button>
    ) : null;
    return {
      key: id ?? "none",
      label: name,
      rows: part.rows.length,
      testId: id ? "groups-v2-group" : "groups-v2-ungrouped",
      empty: t("groups.emptyHint"),
      header: ({ form }) => (
        <span className="flex flex-col items-start">
          <span className={form === "phone" ? "flex flex-col items-start" : "flex flex-wrap items-center gap-x-2.5"}>
            {id ? (
              <button type="button" onClick={() => onOpenWeek({ kind: "group", id })} aria-label={tR5("programW1.openWeek", { name })}
                className={`${form === "phone" ? "min-h-8 pt-1" : "h-7 pointer-coarse:min-h-11"} text-start text-sm font-semibold text-cz-1 wrap-anywhere hover:underline`}>
                {name}
              </button>
            ) : <span className="text-sm font-semibold text-cz-1">{name}</span>}
            <span className="text-xs text-cz-2">{group ? `${count} · ${programLabel(group.programKey)}` : count}</span>
          </span>
          {form === "phone" && followButton(form)}
        </span>
      ),
      actions: id ? ({ form }) => (
        <span className={`inline-flex items-center justify-end ${form === "phone" ? "gap-x-1" : "gap-x-2"}`}>
          {form !== "phone" && followButton(form)}
          <Button variant="secondary" size="sm" className={buttonSize(form)} disabled={busy} onClick={() => onMembers(id)} data-testid="groups-v2-members">
            {tR5("programR5.manage.members")}
          </Button>
          <MenuTrigger placement="bottom end" trigger={(
            <OverlayButton isDisabled={busy} aria-label={tR5("programR5.manage.menu", { name })} data-testid="groups-v2-menu"
              className={`inline-flex items-center justify-center rounded-cz text-cz-2 hover:text-cz-1 disabled:opacity-50 ${form === "phone" ? "-me-2 h-11 w-9" : "h-[26px] w-[26px] pointer-coarse:h-11 pointer-coarse:w-11"}`}>
              <MoreIcon size={18} aria-hidden="true" />
            </OverlayButton>
          )}>
            <Menu aria-label={tR5("programR5.manage.menu", { name })} onAction={(action) => onGroupAction(id, action as GroupMenuAction)}>
              {menuActions.map((action) => (
                <MenuItem key={action} id={action} danger={action === "delete"} data-testid={`groups-v2-${action}`}>
                  {tR5(`programR5.manage.${action}`)}
                </MenuItem>
              ))}
            </Menu>
          </MenuTrigger>
        </span>
      ) : null,
    };
  }) : null;

  const riderCount = t("groups.count", { n: rows.length });
  return (
    <EngineDataTable
      engine={engine}
      columns={columns}
      rows={rows}
      rowKey={(r: GroupsTableRow) => r.id}
      rowProps={() => ({ "data-testid": "groups-v2-rider" })}
      sort={sort}
      sortDir={sortDir}
      onSort={onSort}
      label={tR5("programW1.col.group")}
      count={hasGroups ? null : `${riderCount} · ${tR5("programR5.ownWins")}`}
      standardProps={{
        tableId: "training_groups",
        frameMin: TABLE_MIN_PX,
        sections,
        titleBar: (columnsControl: TitleBarColumns) => (
          <div className="flex items-center justify-between gap-3 px-4 py-1.5 max-sm:py-3">
            {hasGroups ? <p className="text-xs text-cz-2">{tR5("programR5.ownWins")}</p> : (
              <p className="text-xs text-cz-2">
                <span className="me-2.5 text-sm font-semibold text-cz-1 max-sm:block">{tR5("programW1.groups.emptyTitle")}</span>
                {tR5("programW1.groups.emptyBody")}
              </p>
            )}
            <div className="flex shrink-0 items-center gap-2">
              {/* Kolonner kan trækkes på computeren, så de skal også kunne sættes tilbage (TABLE_STANDARD §7). */}
              <TableTitleBar page="training_groups" columns={columnsControl} className="min-h-0! border-b-0! p-0! max-sm:hidden" />
              <Button variant="secondary" size="sm" className="shrink-0 whitespace-nowrap sm:h-8 pointer-coarse:h-auto" disabled={busy} onClick={onNewGroup}
                iconLeft={<PlusIcon size={13} aria-hidden="true" />} data-testid="groups-v2-new">
                {tR5("programR5.manage.newGroup")}
              </Button>
            </div>
          </div>
        ),
      }}
    />
  );
}
