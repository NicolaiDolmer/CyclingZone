// #9785 (tegning godkendt af ejeren 23/12): "Sæsonskiftet". Øverst det, holdet skal nå inden skiftet, og under det
// rækkefølgen for selve skiftet. T1 (docs/design/PAGE_TEMPLATES.md). Siden læser kun: hvert tal og tidspunkt kommer
// fra GET /api/season-change, og et trin, serveren ikke kan stå inde for, er der ikke (lib/seasonChangeView.ts).
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import {
  Button, CalendarIcon, ChevronRightIcon, EmptyState, ErrorState, PageHeader, Section, SectionHeader, SectionStack,
  Skeleton, SkeletonLines,
} from "../components/ui/index.js";
import { buttonClass } from "../components/ui/buttonStyles.js";
import type { SeasonChangePage as SeasonChange } from "../data/seasonChange.ts";
import { useSeasonChangePage } from "../data/useSeasonChange.ts";
import useMinuteNow from "../hooks/useMinuteNow.ts";
import { formatCz } from "../lib/marketValues.js";
import { changeClock, changeHasStarted, deadlineTitle, longDate, timelineRows, todoRows, whenText } from "../lib/seasonChangeView.ts";

/** Det, holdet skal nå. Uden linjer er afsnittet der ikke; efter klokkeslættet er det for sent. */
function TodoSection({ change, nowMs, retry }: { change: SeasonChange; nowMs: number; retry: ReactNode }) {
  const { t, i18n } = useTranslation(["seasonChange", "common", "team"]);
  if (change.todo?.length === 0) return null;
  const title = deadlineTitle(change.changeAt, nowMs, i18n.language);
  return (
    <Section data-testid="season-change-todo">
      <SectionHeader title={t(title.key, title.params ?? {})} />
      {change.todo !== null && (
        <ul role="list" className="-my-[13px] divide-y divide-cz-border">
          {todoRows(change.todo).map((row) => (
            <li key={row.id}>
              <Link to={row.to} className="group flex min-h-11 items-center justify-between gap-3 py-[13px] text-[13.5px]">
                <span className={`min-w-0 tabular-nums ${row.danger ? "text-cz-danger" : "text-cz-1"}`}>
                  {t(row.text.key, { ...row.text.params, amount: row.amount === undefined ? undefined : formatCz(row.amount) })}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-cz-accent-t group-hover:underline">
                  {t(row.link)}
                  <ChevronRightIcon size={13} aria-hidden="true" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!change.todoComplete && (
        <div className={change.todo === null ? "" : "mt-6"}>
          <ErrorState title={t(change.todo === null ? "todo.errorTitle" : "todo.partialTitle")} description={t("error.description")} action={retry} />
        </div>
      )}
    </Section>
  );
}

function TimelineSection({ change, started }: { change: SeasonChange; started: boolean }) {
  const { t, i18n } = useTranslation("seasonChange");
  return (
    <Section data-testid="season-change-steps">
      <SectionHeader title={t("steps.title")} />
      <ol role="list" className="-my-[13px] text-[13.5px]">
        {timelineRows(change, started).map((row) => {
          const when = whenText(row.when, i18n.language);
          return (
            <li key={row.id} className="group grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2.5">
              <span className="py-[13px] text-cz-2 tabular-nums">{when.key ? t(when.key, when.params ?? {}) : when.text}</span>
              <div className="border-b border-cz-border py-[13px] text-cz-1 tabular-nums group-last:border-b-0">
                {t(row.text.key, row.text.params ?? {})}
                {row.bullets.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 ps-4 text-cz-2">
                    {row.bullets.map((bullet) => <li key={bullet.key}>{t(bullet.key, bullet.params ?? {})}</li>)}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

export default function SeasonChangePage() {
  const { t, i18n } = useTranslation(["seasonChange", "common"]);
  const nowMs = useMinuteNow();
  const { page: change, loading, failed, reloading, reload } = useSeasonChangePage();
  const started = change !== null && changeHasStarted(change, nowMs);
  const retry = <Button size="sm" variant="secondary" loading={reloading} onClick={reload}>{t("error.retry")}</Button>;

  let body: ReactNode;
  if (loading) {
    // Uden overskrift: fristerne kommer øverst, og så ville den rykke ned.
    body = <Section><SkeletonLines lines={8} /></Section>;
  } else if (failed) {
    body = <ErrorState title={t("error.title")} description={t("error.description")} action={retry} />;
  } else if (!change) {
    body = (
      <EmptyState icon={<CalendarIcon size={26} aria-hidden="true" />} title={t("empty.title")} description={t("empty.description")}
        action={<Link to="/planning?tab=calendar" className={buttonClass({ variant: "primary", size: "sm" })}>{t("empty.action")}</Link>} />
    );
  } else {
    body = (
      <SectionStack>
        {!started && <TodoSection change={change} nowMs={nowMs} retry={retry} />}
        <TimelineSection change={change} started={started} />
      </SectionStack>
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={t("title")}
        subtitle={change ? t("subtitle", { date: longDate(change.changeAt, i18n.language), time: changeClock(change) })
          : loading ? <span className="flex h-[1.5em] items-center"><Skeleton className="h-4 w-48 max-w-full" /></span> : null}
      />
      {body}
    </div>
  );
}
