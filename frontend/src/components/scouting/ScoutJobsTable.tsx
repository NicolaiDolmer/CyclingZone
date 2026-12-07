// #9119 v2 + #9160 (ejer 6/12 og 7/12): opgaver der koerer og opgaver i koe staar
// i EN tabel (fire kort blev til et). Koeens raekker er nummererede; "Waiting for
// money" vises, naar holdet mangler penge til netop den opgave, og den naeste
// opgave holdet har raad til starter i stedet (koeen blokerer ikke).
import { useTranslation } from "react-i18next";
import RiderNameCell from "../rider/RiderNameCell";
import { Button, DataTable } from "../ui";
import { useScoutCountdown, missionReadyLabel, scoutReadyClock } from "../../lib/scoutCountdown";
import { formatDate } from "../../lib/intl";

type Assignment = {
  id: string;
  kind: string;
  rider_id?: string | null;
  mission_criteria?: unknown;
  ready_at?: string | null;
  travel_cost?: number | null;
  staff_id?: string | null;
};
type QueueItem = {
  id: string;
  kind: string;
  rider_id?: string | null;
  mission_criteria?: unknown;
  position: number;
  waiting_reason?: string | null;
};
type JobConfig = { targetCostPerLevel?: number; missionCost?: number } | null;

export type JobRow =
  | { rowType: "active"; id: string; item: Assignment }
  | { rowType: "queued"; id: string; item: QueueItem; place: number };

type Props = {
  active: Assignment[];
  queue: QueueItem[];
  riderNames: Record<string, string>;
  missionLabel: (criteria: unknown) => string;
  scoutNameFor: ((a: Assignment) => string) | null;
  jobConfig: JobConfig;
  freeAt: string | null;
  cancellingId: string | null;
  onCancel: (id: string) => void;
  onRemove: (id: string) => void;
  onStartMission?: () => void;
};

// Telefon: kort status ("I dag 16:22") uden "Rapport", saa den ikke brydes over tre linjer.
function RunningStatus({ item }: { item: Assignment }) {
  const { t } = useTranslation("scouting");
  const countdown = useScoutCountdown(item.kind === "target" ? (item.ready_at ?? null) : null);
  let long: string;
  let short: string;
  if (item.kind === "target") {
    if (!countdown || countdown.state === "due") { long = t("v2.jobs.reportDue"); short = long; }
    else { long = t("v2.jobs.reportIn", { minutes: countdown.minutes }); short = t("v2.jobs.shortIn", { minutes: countdown.minutes }); }
  } else {
    const label = missionReadyLabel(item.ready_at ?? null);
    if (!label || label.state === "due") { long = t("v2.jobs.reportDue"); short = long; }
    else if (label.state === "today") { long = t("v2.jobs.reportToday", { time: label.time }); short = t("v2.jobs.shortToday", { time: label.time }); }
    else if (label.state === "tomorrow") { long = t("v2.jobs.reportTomorrow", { time: label.time }); short = t("v2.jobs.shortTomorrow", { time: label.time }); }
    else { long = t("v2.jobs.reportOn", { date: formatDate(label.date, "short"), time: label.time }); short = formatDate(label.date, "short"); }
  }
  // Som den gamle side: klokkeslaettet staar i tooltippen.
  const clock = item.ready_at ? scoutReadyClock(item.ready_at) : null;
  return (
    <span className="text-cz-1 tabular-nums whitespace-nowrap" title={clock ? t("queue.readyAtTitle", { time: clock }) : undefined}>
      <span className="sm:hidden">{short}</span>
      <span className="hidden sm:inline">{long}</span>
    </span>
  );
}

export default function ScoutJobsTable({ active, queue, riderNames, missionLabel, scoutNameFor, jobConfig, freeAt, cancellingId, onCancel, onRemove, onStartMission }: Props) {
  const { t } = useTranslation("scouting");
  const rows: JobRow[] = [
    ...active.map((item) => ({ rowType: "active" as const, id: `a-${item.id}`, item })),
    ...[...queue].sort((a, b) => a.position - b.position).map((item, i) => ({ rowType: "queued" as const, id: `q-${item.id}`, item, place: i + 1 })),
  ];
  // Den foerste koe-opgave, holdet har raad til, starter naar en spejder er ledig.
  const firstStartingId = queue.find((q) => q.waiting_reason !== "funds")?.id ?? null;
  const freeClock = freeAt ? missionReadyLabel(freeAt) : null;

  const name = (r: JobRow) => {
    const it = r.item;
    if (it.kind === "target" && it.rider_id) {
      return (
        <RiderNameCell id={it.rider_id} name={riderNames[it.rider_id] ?? "…"} stopPropagation wrap />
      );
    }
    return <span className="text-cz-1">{missionLabel(it.mission_criteria)}</span>;
  };
  const kind = (r: JobRow) => t(r.item.kind === "target" ? "v2.jobs.kindTarget" : "v2.jobs.kindMission");
  const scout = (r: JobRow) => (r.rowType === "active"
    ? (scoutNameFor ? scoutNameFor(r.item) : null)
    : t("v2.jobs.nextFreeScout"));
  const cost = (r: JobRow) => {
    if (r.rowType === "active" && typeof r.item.travel_cost === "number") return r.item.travel_cost;
    return r.item.kind === "mission" ? (jobConfig?.missionCost ?? 6000) : (jobConfig?.targetCostPerLevel ?? 1000);
  };

  const columns = [
    {
      key: "job",
      header: t("v2.jobs.headers.job"),
      sticky: true,
      render: (r: JobRow) => (
        <span className="inline-flex items-baseline gap-2 min-w-0">
          {r.rowType === "queued" && (
            <span className="w-3 shrink-0 text-cz-3 tabular-nums text-2xs" aria-label={String(r.place)}>{r.place}</span>
          )}
          <span className="min-w-0">
            {name(r)}
            {/* Telefon: slags og spejder under navnet, saa der kun er tre kolonner. */}
            <span className="block text-cz-3 text-2xs sm:hidden">
              {kind(r)}{r.rowType === "queued" ? ` · ${t("v2.jobs.inQueue")}` : (scout(r) ? ` · ${scout(r)}` : "")}
            </span>
          </span>
        </span>
      ),
    },
    { key: "kind", header: t("v2.jobs.headers.kind"), desktopOnly: true, render: (r: JobRow) => <span className="text-cz-2">{kind(r)}</span> },
    { key: "scout", header: t("v2.jobs.headers.scout"), desktopOnly: true, render: (r: JobRow) => <span className="text-cz-2">{scout(r) ?? "-"}</span> },
    {
      key: "status",
      header: t("v2.jobs.headers.status"),
      render: (r: JobRow) => {
        if (r.rowType === "active") return <RunningStatus item={r.item} />;
        if (r.item.waiting_reason === "funds") return <span className="text-cz-warning whitespace-nowrap">{t("v2.jobs.waitingFunds")}</span>;
        if (r.item.id === firstStartingId && freeClock && freeClock.state === "today") {
          return (
            <span className="text-cz-2 tabular-nums whitespace-nowrap">
              <span className="sm:hidden">{t("v2.jobs.shortToday", { time: freeClock.time })}</span>
              <span className="hidden sm:inline">{t("v2.jobs.startsAround", { time: freeClock.time })}</span>
            </span>
          );
        }
        return <span className="text-cz-2"><span className="sm:hidden">{t("v2.jobs.shortQueued")}</span><span className="hidden sm:inline">{t("v2.jobs.startsWhenFree")}</span></span>;
      },
    },
    { key: "cost", header: t("v2.jobs.headers.cost"), numeric: true, desktopOnly: true, render: (r: JobRow) => <span className="text-cz-2 tabular-nums">{t("v2.jobs.cost", { cost: cost(r) })}</span> },
    {
      key: "action",
      header: <span className="sr-only">{t("v2.jobs.headers.action")}</span>,
      compact: true,
      render: (r: JobRow) => (r.rowType === "active" ? (
        <Button variant="ghost" size="sm" loading={cancellingId === r.item.id} onClick={() => onCancel(r.item.id)}>{t("v2.jobs.cancel")}</Button>
      ) : (
        <Button variant="ghost" size="sm" onClick={() => onRemove(r.item.id)}>{t("v2.jobs.remove")}</Button>
      )),
    },
  ];

  return (
    <DataTable
      label={t("v2.jobs.title")}
      data-sort-exempt="Aktive opgaver efter frist, derefter koeen i sin egen raekkefoelge"
      columns={columns}
      rows={rows}
      rowKey={(r: JobRow) => r.id}
      mobileDefaults={["status", "action"]}
      mobileColumnCount={2}
      empty={(
        <div className="p-4">
          <p className="text-cz-2 text-[12.5px] m-0">{t("v2.jobs.empty")}</p>
          {onStartMission && (
            <Button variant="secondary" size="sm" className="mt-2.5" onClick={onStartMission}>{t("v2.startMission")}</Button>
          )}
        </div>
      )}
    />
  );
}
