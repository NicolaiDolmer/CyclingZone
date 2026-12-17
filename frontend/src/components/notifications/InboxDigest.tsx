// #9514 · Teksten og detaljerne i en samlet linje i Indbakken (lib/inboxDigests.ts).
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import RiderLink from "../RiderLink";
import { ChevronDownIcon, ChevronRightIcon } from "../ui";
import type { AcademyDigest, DigestEntry, InboxDigest } from "../../lib/inboxDigests.ts";

export type DigestText = { title: string; message: string; cta: string };

function nameList(names: string[], language: string | undefined): string {
  return new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(names);
}

function academyText(digest: AcademyDigest, t: TFunction, language: string | undefined): DigestText {
  const count = digest.riders.length;
  const names = nameList(digest.riders.map((rider) => rider.name), language);
  const seasons = digest.riders.map((rider) => rider.endSeason);
  const known = seasons.filter((season): season is number => season !== null);
  const key = known.length < count
    ? "digest.academy.names"
    : new Set(known).size === 1 ? "digest.academy.sameEnd" : "digest.academy.mixedEnd";
  return {
    title: t("digest.academy.title", { count }),
    message: t(key, { count, names, season: String(Math.min(...known)) }),
    cta: t("digest.academy.cta"),
  };
}

export function digestText(digest: InboxDigest, t: TFunction, language: string | undefined): DigestText {
  return academyText(digest, t, language);
}

/** Pilen på en samlet linje: en rigtig knap, så linjen også kan foldes ud med tastaturet. */
export function DigestToggle({ expanded, controls, onToggle }: {
  expanded: boolean; controls: string; onToggle: () => void;
}) {
  const { t } = useTranslation("notifications");
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      aria-label={t("digest.details")}
      onClick={(event) => { event.stopPropagation(); onToggle(); }}
      className="-my-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-cz text-cz-3 transition-colors hover:text-cz-1 sm:min-h-9 sm:min-w-9"
    >
      {expanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
    </button>
  );
}

/** Det, der er foldet væk: én linje pr. rytter med kontraktens længde. */
export function DigestDetails({ entry, timeAgo }: { entry: DigestEntry; timeAgo: (date: string) => string }) {
  const { t } = useTranslation("notifications");
  // Rådet fra kontraktvarslet må ikke forsvinde, når varslet er foldet ind.
  const hasContractNotice = entry.items.some((item) => item.type === "contract_expiring");
  return (
    <>
    <ul className="flex flex-col gap-1.5">
      {entry.digest.riders.map((rider) => (
        <li key={rider.id} className="flex items-start gap-2 text-xs leading-relaxed">
          <span className="min-w-20 whitespace-nowrap font-data text-2xs tabular-nums leading-relaxed text-cz-3">{timeAgo(rider.signedAt)}</span>
          <span className="flex-1 text-cz-2">
            <RiderLink id={rider.id} stopPropagation className="text-cz-1 transition-colors hover:text-cz-accent-t">
              {rider.name}
            </RiderLink>
            {rider.endSeason !== null && <span className="block">{t("digest.academy.contract", { season: String(rider.endSeason) })}</span>}
          </span>
        </li>
      ))}
    </ul>
    {hasContractNotice && <p className="mt-2 text-xs leading-relaxed text-cz-2">{t("digest.academy.extendHint")}</p>}
    </>
  );
}
