// #9514 · Teksten og detaljerne i en samlet linje i Indbakken (lib/inboxDigests.ts).
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import RiderNameCell from "../rider/RiderNameCell";
import { ChevronDownIcon, ChevronRightIcon } from "../ui";
import type { AcademyDigest, BoardDigest, DigestEntry, InboxDigest, InboxRow, SeasonDigest, SquadDigest } from "../../lib/inboxDigests.ts";
import { formatNumber } from "../../lib/intl.js";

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

// Teksterne til (b) og (c) ligger i backendMessages, så push siger det samme.
const backendText = { ns: "backendMessages" };

function seasonText(digest: SeasonDigest, t: TFunction): DigestText {
  const { rank, poolSize, division, nextDivision, moved, sponsorAmount, ridersLeft, contractsExpiring, started } = digest;
  const sentences: string[] = [];
  if (rank !== null && poolSize !== null && division !== null) {
    // Division 1 er den øverste: et lavere tal er en oprykning.
    const move = nextDivision === null ? "noNext" : nextDivision < division ? "up" : nextDivision > division ? "down" : "same";
    sentences.push(t(`digest.season.result.${move}`, {
      rank, poolSize, division: String(nextDivision ?? division),
    }));
  } else if (moved && nextDivision !== null) {
    // Uden placering siges op- eller nedrykningen med sin egen beskeds ord.
    const code = moved === "up" ? "divisionPromoted" : "divisionRelegated";
    sentences.push(t(`notif.${code}.message`, { ...backendText, division: String(nextDivision) }));
  }
  if (sponsorAmount !== null) sentences.push(t("digest.season.sponsor", { amount: formatNumber(sponsorAmount) }));
  const season = String(started);
  if (ridersLeft > 0 && contractsExpiring > 0) sentences.push(t("digest.season.leftAndExpiring", { left: ridersLeft, expiring: contractsExpiring, season }));
  else if (ridersLeft > 0) sentences.push(t("digest.season.left", { left: ridersLeft }));
  else if (contractsExpiring > 0) sentences.push(t("digest.season.expiring", { expiring: contractsExpiring, season }));
  return {
    title: t("digest.season.title", { ended: String(digest.ended), started: season }),
    message: sentences.join(" "),
    cta: t("digest.season.cta"),
  };
}

function boardText(digest: BoardDigest, t: TFunction): DigestText {
  return {
    title: t("notif.digest.boardMeeting.title", backendText),
    message: t("notif.digest.boardMeeting.message", { ...backendText, days: digest.days }),
    cta: t("digest.board.cta"),
  };
}

function squadText({ squads }: SquadDigest, t: TFunction, language: string | undefined): DigestText {
  const cta = t("digest.squad.cta");
  const [first] = squads;
  if (squads.length === 1) {
    return {
      title: t(`notif.digest.squadMissing.title.${first.squad}`, { ...backendText, missing: first.min - first.count }),
      message: t("notif.digest.squadMissing.message", { ...backendText, count: first.count, min: first.min }),
      cta,
    };
  }
  const entries = squads.map(({ squad, count }) => t(`notif.digest.squadMissing.entry.${squad}`, { ...backendText, count }));
  return {
    title: t("notif.digest.squadMissing.titleMany", { ...backendText, count: squads.length }),
    message: t("notif.digest.squadMissing.messageMany", { ...backendText, squads: nameList(entries, language), min: first.min }),
    cta,
  };
}

export function digestText(digest: InboxDigest, t: TFunction, language: string | undefined): DigestText {
  switch (digest.kind) {
    case "academy_signed": return academyText(digest, t, language);
    case "season_change": return seasonText(digest, t);
    case "board_meeting": return boardText(digest, t);
    case "squad_missing": return squadText(digest, t, language);
  }
}

/** Pilen på en samlet linje: en rigtig knap, så linjen også kan foldes ud med tastaturet. */
export function DigestToggle({ expanded, controls, onToggle, className }: {
  expanded: boolean; controls: string; onToggle: () => void; className: string;
}) {
  const { t } = useTranslation("notifications");
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      aria-label={t("digest.details")}
      onClick={(event) => { event.stopPropagation(); onToggle(); }}
      className={className}
    >
      {expanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
    </button>
  );
}

type DetailsProps = {
  entry: DigestEntry;
  timeAgo: (date: string) => string;
  /** Den oprindelige beskeds egen tekst, som siden selv ville vise den. */
  original: (row: InboxRow) => { title: string; message: string };
};

/** Det, der er foldet væk. */
export function DigestDetails({ entry, timeAgo, original }: DetailsProps) {
  if (entry.digest.kind === "academy_signed") return <AcademyDetails entry={entry} digest={entry.digest} timeAgo={timeAgo} />;
  // Alle andre samlede linjer viser hver oprindelig besked i sin helhed, i den
  // rækkefølge de kom, så ingen oplysning forsvinder.
  return (
    <ul className="flex flex-col divide-y divide-cz-border">
      {[...entry.items].reverse().map((row) => {
        const { title, message } = original(row);
        return (
          <li key={row.id} className="py-2 text-xs leading-relaxed first:pt-0 last:pb-0">
            <p className="font-medium text-cz-1">{title}</p>
            <p className="whitespace-pre-line text-cz-2">{message}</p>
          </li>
        );
      })}
    </ul>
  );
}

/** Én linje pr. rytter med kontraktens længde. */
function AcademyDetails({ entry, digest, timeAgo }: { entry: DigestEntry; digest: AcademyDigest; timeAgo: DetailsProps["timeAgo"] }) {
  const { t } = useTranslation("notifications");
  // Rådet fra kontraktvarslet må ikke forsvinde, når varslet er foldet ind.
  const hasContractNotice = entry.items.some((item) => item.type === "contract_expiring");
  return (
    <>
    <ul className="flex flex-col gap-1.5">
      {digest.riders.map((rider) => (
        <li key={rider.id} className="flex items-start gap-2 text-xs leading-relaxed">
          <span className="min-w-20 whitespace-nowrap font-data text-2xs tabular-nums leading-relaxed text-cz-3">{timeAgo(rider.signedAt)}</span>
          <span className="flex-1 text-cz-2">
            <RiderNameCell id={rider.id} name={rider.name} wrap stopPropagation className="text-cz-1 transition-colors hover:text-cz-accent-t" />
            {rider.endSeason !== null && <span className="block">{t("digest.academy.contract", { season: String(rider.endSeason) })}</span>}
          </span>
        </li>
      ))}
    </ul>
    {hasContractNotice && <p className="mt-2 text-xs leading-relaxed text-cz-2">{t("digest.academy.extendHint")}</p>}
    </>
  );
}
