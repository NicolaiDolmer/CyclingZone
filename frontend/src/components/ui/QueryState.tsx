import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import Button from "./Button.jsx";
import ErrorState from "./ErrorState.jsx";
import { SkeletonLines } from "./Skeleton.jsx";
import { queryView } from "../../data/queryView.ts";

// #6494 trin 1 + #9082: fælles indlæsning/fejl/tom for én læsning fra datalaget, efter
// sideskabelonerne (docs/design/PAGE_TEMPLATES.md, states-sheet). Kortets hoved og ramme
// bliver stående hos kalderen; kun kroppen skifter. Reglerne bor i data/queryView.ts.
//
// Altid en vej videre: fejl uden data viser "Prøv igen" (secondary sm, aldrig guld) og
// "Gå tilbage". Et 429/401 uden data viser et stille skelet med "Prøv igen", ingen timer.

export interface QueryStateProps<T> {
  /** Querys felter: `data`, `error` og `refetch`. */
  query: { data: T | undefined; error: unknown; refetch: () => unknown };
  /** Sidens vurdering af om svaret er tomt (fx en tom liste). */
  isEmpty?: (data: T) => boolean;
  /** Sidens EmptyState (med sin ene handling, PAGE_TEMPLATES). */
  empty?: ReactNode;
  /** Skelet med samme geometri som indholdet. Standard: fire skeletlinjer. */
  skeleton?: ReactNode;
  /** Mål for "Gå tilbage". Standard: forrige side i historikken. */
  backTo?: string;
  children: (data: T) => ReactNode;
}

export default function QueryState<T>({ query, isEmpty, empty = null, skeleton, backTo, children }: QueryStateProps<T>) {
  const { t } = useTranslation("errors");
  const navigate = useNavigate();
  const hasData = query.data !== undefined;
  const view = queryView({
    error: query.error,
    hasData,
    isEmpty: hasData && isEmpty ? isEmpty(query.data as T) : false,
  });
  const placeholder = skeleton ?? <SkeletonLines lines={4} />;
  const retry = (
    <Button variant="secondary" size="sm" onClick={() => { void query.refetch(); }}>
      {t("dataState.retry")}
    </Button>
  );

  switch (view.kind) {
    case "loading":
      return <div aria-busy="true">{placeholder}</div>;
    case "waiting":
      return (
        <div aria-busy="true" className="flex flex-col gap-3">
          {placeholder}
          <p className="text-[13px] text-cz-2">{t("dataState.waiting")}</p>
          <div>{retry}</div>
        </div>
      );
    case "error":
      return (
        <ErrorState
          title={t("dataState.title")}
          description={view.network ? t("dataState.network") : t("dataState.description")}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {retry}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { if (backTo) navigate(backTo); else navigate(-1); }}
              >
                {t("dataState.back")}
              </Button>
            </div>
          }
        />
      );
    case "empty":
      return <>{empty}</>;
    case "content":
      return <>{children(query.data as T)}</>;
  }
}
