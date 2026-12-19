// #6150 · Vote-fanen (spec §3.2): idéer ejeren overvejer, med begge skalaer
// som i dag, men i to trin (ejer 4/10): først kun "Good idea?"; når den er
// valgt, eller der allerede er en stemme, folder "Important to you?" ud. Kun
// rækken selv vokser. Stemmen gemmes, når begge er valgt (buildVotePayload).
import { CommunityIdeaDetails, usePlayerIdeasTab } from "./PlayerIdeas.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { isRated, roadmapRowId, splitIdeaDeck, POPULAR_VOTES, type RoadmapItem, type RoadmapVote } from "../../lib/roadmapModel.ts";
import { categoryCounts, itemCategories, roadmapCategoryLabel } from "../../lib/roadmapVoting.js";
import { Button, EmptyState, Section, SectionHeader } from "./roadmapUi.ts";
import VoteControls, { type VoteDraft } from "./VoteControls.tsx";
import { RowTitle, SkeletonRows, ROW_LIST } from "./RoadmapRows.tsx";
import { itemCategoryTitle, localTitle, shortDate, type SaveState } from "./roadmapFormat.ts";
import { reconcileIdeaQueue, voteQueuePageSize, VOTE_QUEUE_LIMIT, VOTE_QUEUE_STEP } from "../../lib/roadmapVoteQueue.ts";
import { buttonClass } from "../ui/buttonStyles.js";
import { CheckIcon, MessageIcon, Select } from "../ui/index.js";

export const FORUM_ROADMAP_PATH = "/forum?category=roadmap";

export type { VoteDraft };

export interface VoteTabProps {
  loading: boolean;
  /** Alle idéer på Stem; gemte svar filtreres i køen uden at ændre kategorierne. */
  ideas: RoadmapItem[];
  /** Hvor mange idéer der findes i alt, før filteret. */
  ideasTotal: number;
  /** Idéer uden spillerens svar: samme tal som på fanen (#7735). */
  unrated: number;
  onlyUnrated: boolean;
  drafts: Record<string, VoteDraft>;
  /** De gemte svar. Et Ved ikke står kun her, for en kladde har ingen tal at vise. */
  votes: Map<string, RoadmapVote>;
  saveState: Record<string, SaveState>;
  canVote: boolean;
  isNew: (item: RoadmapItem) => boolean;
  onScore: (item: RoadmapItem, axis: "idea" | "importance", value: number) => void;
  onDontKnow: (item: RoadmapItem) => void;
  onShowAll: () => void;
  /** Stemmer pr. idé; null = ukendt, og så vises alle idéer. */
  voteCounts: Map<string, number> | null;
  /** Punktet et søgehit åbnede; gemmer det sig bag knappen, åbnes listen. */
  revealId?: string | null;
}

export default function VoteTab(props: VoteTabProps) {
  const { t, i18n } = useTranslation("roadmap");
  const [area, setArea] = useState("all");
  const [mode, setMode] = useState<"priority" | "popular" | "newest">("priority");
  const [size, setSize] = useState(VOTE_QUEUE_STEP);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [queue, setQueue] = useState<RoadmapItem[]>([]);
  const [lastSaved, setLastSaved] = useState("");
  const focusRow = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const revealRef = useRef<string | null>(null);
  // Søgning åbner en ny fanevisning. Et allerede gemt svar vises med vilje.
  const [wasSavedAtReveal] = useState(() => !!props.revealId && props.saveState[props.revealId] === "saved");
  const { loading, ideas, ideasTotal, onlyUnrated } = props;

  // #6923: med fanen Ideas peger linket dertil i stedet for forummet.
  const ideasTab = usePlayerIdeasTab().visible;
  const forumLink = (
    <Link to={ideasTab ? "/roadmap?tab=ideas" : FORUM_ROADMAP_PATH} className="inline-flex items-center gap-1.5 text-xs font-medium text-cz-accent-t hover:underline">
      <MessageIcon size={13} aria-hidden="true" />
      {t(ideasTab ? "vote.suggestIdea" : "vote.forum")}
    </Link>
  );

  const counts = categoryCounts(ideas);
  const activeArea = counts.some((entry) => entry.key === area) ? area : "all";
  const inArea = activeArea === "all" ? ideas : ideas.filter((item) => itemCategories(item).includes(activeArea));
  const eligible = inArea.filter((item) => !onlyUnrated || !isRated(item, props.votes.get(item.id)));
  const { first, rest } = splitIdeaDeck(eligible, props.voteCounts, props.votes, false);
  const popular = props.voteCounts ? eligible.filter((item) => (props.voteCounts?.get(item.id) ?? 0) >= POPULAR_VOTES) : [];
  const newest = (a: RoadmapItem, b: RoadmapItem) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || a.id.localeCompare(b.id);
  const pool = mode === "newest" ? [...eligible].sort(newest) : mode === "popular" ? popular.sort(newest) : first;
  const maxPage = Math.max(0, Math.ceil(pool.length / VOTE_QUEUE_LIMIT) - 1);
  const currentPage = Math.min(page, maxPage);
  const window = pool.slice(currentPage * VOTE_QUEUE_LIMIT);
  const revealing = props.revealId && (wasSavedAtReveal || props.saveState[props.revealId] !== "saved") ? props.revealId : null;
  const revealedItem = revealing && ideas.find((item) => item.id === revealing);
  const candidates = revealedItem && !window.some((item) => item.id === revealedItem.id) ? [...window, revealedItem] : window;
  const shown = reconcileIdeaQueue(queue.map(({ id }) => id), candidates, size, revealing);
  const shownIds = shown.map((item) => item.id).join("|");
  const queueIds = queue.map((item) => item.id).join("|");

  // eslint-disable-next-line react-hooks/exhaustive-deps -- #9539: fundet, da #5271 udvidede ESLint til TypeScript
  useLayoutEffect(() => {
    if (shownIds === queueIds) return;
    const saved = queue.find((item) => !shown.some(({ id }) => id === item.id) && props.saveState[item.id] === "saved");
    if (saved) {
      setLastSaved(localTitle(saved, i18n.language));
      if (expanded === saved.id) setExpanded(null);
      if (focusRow.current === saved.id && (!document.activeElement || document.activeElement === document.body || listRef.current?.contains(document.activeElement))) {
        const oldIndex = queue.findIndex((item) => item.id === saved.id);
        const nextId = shown[Math.min(oldIndex, shown.length - 1)]?.id;
        const row = nextId ? document.getElementById(roadmapRowId(nextId)) : null;
        const mobile = row?.querySelector<HTMLButtonElement>("[data-idea-toggle]");
        (mobile?.getClientRects().length ? mobile : row ?? statusRef.current)?.focus({ preventScroll: true });
      }
    }
    setQueue(shown);
  });
  useEffect(() => {
    if (!revealing || revealRef.current === revealing) return;
    revealRef.current = revealing;
    setExpanded(revealing);
  }, [revealing]);
  useEffect(() => {
    setQueue([]);
    setSize(VOTE_QUEUE_STEP);
    setPage(0);
  }, [onlyUnrated]);

  function resetView() {
    setQueue([]);
    setSize(VOTE_QUEUE_STEP);
    setPage(0);
    setExpanded(null);
    setLastSaved("");
  }

  if (!loading && ideasTotal === 0) {
    return (
      <EmptyState
        icon={<MessageIcon size={26} aria-hidden="true" />}
        title={t("empty.voteNone.title")}
        description={t("empty.voteNone.description")}
        action={<Link to={FORUM_ROADMAP_PATH} className={buttonClass({ variant: "secondary", size: "sm" })}>{t("empty.voteNone.action")}</Link>}
      />
    );
  }

  return (
    <Section aria-busy={loading || undefined}>
      {/* Telefon: titel og hint stakkes, så titlen aldrig brydes mod hintet. */}
      <SectionHeader
        title={t("vote.title")}
        meta={t("vote.hint")}
        className="sr-only sm:not-sr-only sm:flex-row sm:gap-y-3"
      />
      {loading ? (
        <SkeletonRows withScale />
      ) : eligible.length === 0 && !revealedItem && onlyUnrated && activeArea === "all" ? (
        <EmptyState
          icon={<CheckIcon size={26} aria-hidden="true" />}
          title={t("empty.vote.title")}
          description={t("empty.vote.description")}
          action={<Button variant="secondary" size="sm" onClick={props.onShowAll}>{t("empty.vote.action")}</Button>}
        />
      ) : (
        <>
          {/* #7735: fanen tæller manglende svar, "Alle" tæller alle idéer. Linjen binder de to tal sammen. */}
          {props.canVote && props.unrated > 0 && (
            <p className="sr-only text-xs text-cz-2 tabular-nums sm:not-sr-only sm:mb-2">{t("vote.unrated", { unrated: props.unrated, total: ideasTotal })}</p>
          )}
          <div className={`mb-1 grid max-w-sm gap-2 sm:mb-2 ${counts.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
            {counts.length > 1 && (
              <Select size="sm" className="w-full min-w-0" aria-label={t("vote.areaLabel")} value={activeArea} onChange={(event: ChangeEvent<HTMLSelectElement>) => { resetView(); setArea(event.target.value); }}>
                <option value="all">{t("vote.all")} ({ideasTotal})</option>
                {counts.map(({ key, count }) => (
                  <option key={key} value={key}>{roadmapCategoryLabel(key, i18n.language)} ({count})</option>
                ))}
              </Select>
            )}
            <Select size="sm" className="w-full min-w-0" aria-label={t("vote.sort")} value={mode} onChange={(event: ChangeEvent<HTMLSelectElement>) => { resetView(); setMode(event.target.value as typeof mode); }}>
              <option value="priority">{t("vote.priority")}</option>
              <option value="newest">{t("vote.newest")}</option>
              {props.voteCounts && <option value="popular">{t("vote.popular")}</option>}
            </Select>
          </div>
          <div aria-hidden="true" className="hidden gap-4 border-b border-cz-border pb-2 text-xs text-cz-3 lg:pointer-fine:grid lg:pointer-fine:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_6rem_minmax(19rem,auto)]">
            <span>{t("vote.ideaColumn")}</span><span>{t("vote.categoryColumn")}</span><span>{t("vote.dateColumn")}</span><span>{t("tabs.vote")}</span>
          </div>
          {shown.length === 0 && <p className="py-3 text-sm text-cz-2">{t("vote.noIdeasHere")}</p>}
          <ul ref={listRef} className={ROW_LIST} data-testid="roadmap-vote-queue">
            {shown.map((item) => {
              const rowId = roadmapRowId(item.id);
              const category = itemCategoryTitle(item, i18n.language);
              const date = shortDate(item.created_at, i18n.language, true);
              const title = <RowTitle isNew={props.isNew(item)} newLabel={t("labels.new")}>{localTitle(item, i18n.language)}</RowTitle>;
              const meta = <span className="block truncate text-xs text-cz-3">{category}{date && <> · <time dateTime={item.created_at}>{date}</time></>}</span>;
              return (
                <li key={item.id} id={roadmapRowId(item.id)} tabIndex={-1} onFocusCapture={() => { focusRow.current = item.id; }} className="relative sm:pointer-fine:flex sm:pointer-fine:items-start sm:pointer-fine:gap-4 sm:pointer-fine:py-3 lg:pointer-fine:grid lg:pointer-fine:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_6rem_minmax(19rem,auto)]">
                  <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center pe-6 sm:pointer-fine:block sm:pointer-fine:min-h-0 sm:pointer-fine:pe-0">
                    <div id={`${rowId}-title`} className="[&_.leading-relaxed]:leading-5">{title}</div>
                    <CommunityIdeaDetails itemId={item.id} />
                    <div className="lg:pointer-fine:hidden">{meta}</div>
                  </div>
                  <div className="hidden min-w-0 pt-1 text-xs text-cz-3 lg:pointer-fine:block">{category}</div>
                  <div className="hidden pt-1 text-xs text-cz-3 lg:pointer-fine:block">{date ? <time dateTime={item.created_at}>{date}</time> : "–"}</div>
                  {props.canVote && (
                    <>
                      <button type="button" data-idea-toggle="" aria-labelledby={`${rowId}-title`} aria-expanded={expanded === item.id} aria-controls={`${rowId}-controls`} onClick={() => setExpanded(expanded === item.id ? null : item.id)} className="absolute inset-x-0 top-0 flex min-h-11 items-center justify-end rounded-cz text-cz-3 sm:pointer-fine:hidden">
                        <span aria-hidden="true">{expanded === item.id ? "−" : "+"}</span>
                      </button>
                      <div id={`${rowId}-controls`} className={expanded === item.id ? "pb-2 sm:pb-0" : "hidden sm:pointer-fine:block"}>
                        <VoteControls item={item} draft={props.drafts[item.id]} vote={props.votes.get(item.id)} state={props.saveState[item.id]} onScore={props.onScore} onDontKnow={props.onDontKnow} />
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            {size < VOTE_QUEUE_LIMIT && window.length > size && (
              <Button variant="secondary" size="sm" onClick={() => setSize(voteQueuePageSize(size + VOTE_QUEUE_STEP))}>
                {t("vote.expandQueue", { count: voteQueuePageSize(size + VOTE_QUEUE_STEP) })}
              </Button>
            )}
            {currentPage > 0 && (
              <Button variant="secondary" size="sm" onClick={() => { setQueue([]); setExpanded(null); setPage(currentPage - 1); }}>{t("vote.prevQueue")}</Button>
            )}
            {size === VOTE_QUEUE_LIMIT && currentPage < maxPage && (
              <Button variant="secondary" size="sm" onClick={() => { setQueue([]); setExpanded(null); setPage(currentPage + 1); }}>{t("vote.nextQueue")}</Button>
            )}
            {mode === "priority" && rest.length > 0 && (
              <Button variant="secondary" size="sm" onClick={() => { resetView(); setMode("popular"); }}>{t("vote.showPopular", { votes: POPULAR_VOTES, count: rest.length })}</Button>
            )}
          </div>
        </>
      )}
      <p ref={statusRef} tabIndex={-1} role="status" className={lastSaved ? "mt-2 text-xs text-cz-3" : "sr-only"}>{lastSaved && t("vote.savedIdea", { title: lastSaved })}</p>
      <div className="mt-4 pt-3 border-t border-cz-border">{forumLink}</div>
    </Section>
  );
}
