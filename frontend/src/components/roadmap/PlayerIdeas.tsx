import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PUBLIC_ROADMAP_CATEGORIES as categories, roadmapCategoryLabel } from "../../lib/roadmapVoting.js";
import { controlClass } from "../ui/fieldStyles.js";
import { similarPublicIdeas, type RoadmapItem } from "../../lib/roadmapModel.ts";
import { buttonClass } from "../ui/buttonStyles.js";
import { Tab } from "../ui/Tabs.jsx";
import { usePlayerIdeasFlagState } from "../../lib/usePlayerIdeasFlag.ts";
import { loadPublicIdeas, loadPlayerIdeas, findSubmittedIdea, submitIdea, approveIdea, setIdeaFollow, type PlayerState, type PrivateIdea, type PublicIdea } from "../../lib/playerIdeas.ts";

// #6923: spillernes egne roadmap-idéer. Al tekst går gennem i18n (namespace roadmap, playerIdeas.*);
// kun selve idéerne skrives på engelsk, så alle managere kan læse og stemme på dem.
const secondary = buttonClass({ variant: "secondary", size: "sm" }) + " min-h-11 min-w-11";
const inputStyle = controlClass() + " mt-1 block min-h-11";
const blankState: PlayerState = { eligible: false, handle: "", mine: [], follows: [] };
type IdeasState = {
  enabled: boolean; ready: boolean; userId: string | null; player: PlayerState; cards: PublicIdea[]; reload: () => void;
};
const IdeasContext = createContext<IdeasState>({ enabled: false, ready: false, userId: null, player: blankState, cards: [], reload: () => {} });

const STATUS_KEYS: Record<string, string> = {
  received: "statusReceived", needs_author_approval: "statusNeedsApproval", voting: "statusVoting",
  planned: "statusPlanned", live: "statusLive", duplicate: "statusDuplicate", not_selected: "statusNotSelected", archived: "statusArchived",
};

// Kontakten player_ideas_6923 styrer hele spillerfladen. Slukket kaldes ingen idé-RPC'er.
export function PlayerIdeasProvider({ userId, authResolved = true, children }: { userId: string | null; authResolved?: boolean; children: ReactNode }) {
  const flag = usePlayerIdeasFlagState();
  return <AccountIdeas key={userId ?? "guest"} flag={flag} authResolved={authResolved} userId={userId}>{children}</AccountIdeas>;
}

function AccountIdeas({ flag, authResolved, userId, children }: { flag: boolean | null; authResolved: boolean; userId: string | null; children: ReactNode }) {
  const enabled = flag === true;
  const [player, setPlayer] = useState(blankState);
  const [playerLoaded, setPlayerLoaded] = useState(false);
  const [cards, setCards] = useState<PublicIdea[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadPublicIdeas().then(rows => { if (active) setCards(rows); }).catch(() => {});
    if (userId) loadPlayerIdeas().then(next => {
      if (active) { setPlayer(next); setPlayerLoaded(true); }
    }).catch(() => { if (active) { setPlayer(blankState); setPlayerLoaded(true); } });
    return () => { active = false; };
  }, [enabled, revision, userId]);
  // ready: vi ved om fanen skal vises (kontakten er hentet, og spillerens adgang er hentet hvis logget ind).
  const ready = flag === false || (enabled && authResolved && (!userId || playerLoaded));
  return <IdeasContext.Provider value={{ enabled, ready, userId, player, cards, reload: () => setRevision(n => n + 1) }}>{children}</IdeasContext.Provider>;
}

/** Fanen "Ideas" vises kun, når kontakten er tændt, og spilleren kan indsende eller allerede har idéer/følger. */
export function usePlayerIdeasTab(): { ready: boolean; visible: boolean } {
  const { enabled, ready, player } = useContext(IdeasContext);
  return { ready, visible: enabled && (player.eligible || player.mine.length > 0 || player.follows.length > 0) };
}

function useIdeaText() {
  const { t, i18n } = useTranslation("roadmap");
  const lang = i18n.language?.slice(0, 2) ?? "en";
  return {
    t: (key: string, params: Record<string, unknown> = {}) => String(t(`playerIdeas.${key}`, params)),
    lang,
    category: (key: string) => roadmapCategoryLabel(key, lang) || key,
  };
}

function Follow({ itemId, allowNew = true }: { itemId: string; allowNew?: boolean }) {
  const { player, reload } = useContext(IdeasContext);
  const { t } = useIdeaText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const following = player.follows.includes(itemId);
  if ((!player.eligible || !allowNew) && !following) return null;
  async function changeFollow() {
    setBusy(true);
    setError(false);
    try {
      await setIdeaFollow(itemId, !following);
      reload();
    } catch {
      setError(true);
    } finally { setBusy(false); }
  }
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" className={secondary} aria-pressed={following} disabled={busy} onClick={changeFollow}>{following ? t("unfollow") : t("follow")}</button>
    {error && <span role="alert">{t("saveFailed")}</span>}
  </span>;
}

/** Kompakt metadata-linje i stemmerækken og de andre faner: hvem foreslog, en kort forklaring og Følg. */
export function CommunityIdeaDetails({ itemId, allowNewFollow = true }: { itemId: string; allowNewFollow?: boolean }) {
  const { enabled, cards } = useContext(IdeasContext);
  const { t, lang } = useIdeaText();
  if (!enabled) return null;
  const card = cards.find(row => row.item_id === itemId);
  if (!card) return null;
  return <div className="mt-0.5 flex items-center justify-between gap-2">
    <div className="min-w-0">
      <p className="text-xs text-cz-3">{card.handle ? t("cardBy", { name: card.handle }) : t("cardLabel")}{lang !== "en" && <> · {t("writtenInEnglish")}</>}</p>
      <p lang="en" title={card.explanation} className="line-clamp-1 break-words text-xs text-cz-2">{card.explanation}</p>
    </div>
    <Follow itemId={itemId} allowNew={allowNewFollow} />
  </div>;
}

function pendingRequest(userId: string | null, value?: string): string {
  if (!userId) return "";
  const key = "cz_idea_submission_pending_" + userId;
  try {
    if (value === undefined) return sessionStorage.getItem(key) ?? "";
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* The open form also keeps the token in memory. */ }
  return "";
}

/** Indholdet af fanen "Ideas": formular med lignende idéer, Mine idéer og Idéer du følger. */
export function PlayerIdeasPanel({ items, openMine = false }: { items: RoadmapItem[]; openMine?: boolean }) {
  const { t, category: categoryName } = useIdeaText();
  const { enabled, userId, player, reload } = useContext(IdeasContext);
  const [form, setForm] = useState(false);
  const [title, setTitle] = useState("");
  const [explanation, setExplanation] = useState("");
  const [category, setCategory] = useState("");
  const [publicName, setPublicName] = useState(false);
  // Persist only the token for this account. The database supplies the saved text and consent.
  const [requestId, setRequestId] = useState(() => pendingRequest(userId));
  const [needsCheck, setNeedsCheck] = useState(Boolean(requestId));
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // Indbakkens link (?myIdeas=1) lander direkte på "Mine idéer".
  useEffect(() => {
    if (enabled && openMine) document.getElementById("my-ideas")?.scrollIntoView({ block: "start" });
  }, [enabled, openMine]);
  if (!enabled) return null;
  const creditLabel = (idea: PrivateIdea) => !idea.public_name ? t("nameHidden")
    : idea.handle ? t("nameShown", { name: idea.handle }) : t("nameShownPending");
  // All search candidates come from the existing public, approved roadmap query.
  const matches = similarPublicIdeas(title, items);
  function clearForm() {
    pendingRequest(userId, "");
    setRequestId(""); setNeedsCheck(false); setForm(false); setPreview(false);
    setTitle(""); setExplanation(""); setCategory(""); setPublicName(false);
  }
  async function reconcile() {
    setBusy(true);
    setMessage("");
    try {
      const saved = await findSubmittedIdea(requestId);
      if (saved) {
        clearForm(); reload();
        setMessage(`${t("alreadyReceived", { title: saved.title })} ${creditLabel(saved)}.`);
      } else {
        // An earlier request can still commit after this read. Keep the same key for
        // any edit/retry so the database can resolve that race without a second idea.
        setNeedsCheck(false); setPreview(false); setPublicName(false); setForm(true);
        setMessage(t("notFound"));
      }
    } catch {
      setMessage(t("checkFailed"));
    } finally { setBusy(false); }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy || needsCheck) return;
    if (!preview) {
      if (!requestId) setRequestId(crypto.randomUUID());
      setPreview(true); return;
    }
    setBusy(true);
    setMessage("");
    try {
      pendingRequest(userId, requestId);
      await submitIdea(title.trim(), explanation.trim(), category, publicName, requestId, player.handle);
      clearForm();
      setMessage(t("received")); reload();
    } catch {
      setNeedsCheck(true); setPreview(false); reload();
      setMessage(t("submitFailed"));
    }
    finally { setBusy(false); }
  }
  async function approve(id: string, version: number) {
    setBusy(true); setMessage("");
    try { await approveIdea(id, version); setMessage(t("revisionApproved")); }
    catch { setMessage(t("approveFailed")); }
    finally { reload(); setBusy(false); }
  }
  return <div className="space-y-4 text-cz-1">
    <section className="rounded-cz border border-cz-border bg-cz-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl">
          <h2 className="text-lg font-semibold">{t("heading")}</h2>
          <p className="mt-1 text-sm text-cz-2">{t("intro")}</p>
        </div>
        {player.eligible && !needsCheck && <button type="button" className={form ? secondary : buttonClass({ size: "sm" }) + " min-h-11"} aria-expanded={form} disabled={busy} onClick={() => { setForm(!form); setMessage(""); }}>{form ? t("closeForm") : t("suggest")}</button>}
      </div>
      {needsCheck && <button type="button" className={secondary + " mt-3"} disabled={busy} onClick={reconcile}>{t("checkSaved")}</button>}
      {player.eligible && form && !needsCheck && <form onSubmit={send} className="mt-4 grid max-w-xl gap-3 text-sm">
        {preview ? <div className="space-y-1 break-words rounded-cz border border-cz-border p-3">
          <h3 className="font-semibold">{t("previewHeading")}</h3>
          <p className="text-xs text-cz-3">{publicName && player.handle ? t("cardBy", { name: player.handle }) : t("cardLabel")} · {categoryName(category)}</p>
          <p lang="en" className="font-semibold">{title}</p><p lang="en" className="whitespace-pre-wrap">{explanation}</p>
        </div> : <>
          <p className="text-cz-2">{t("englishNote")}</p>
          <label>{t("titleLabel")}<input lang="en" required maxLength={120} value={title} className={inputStyle} onChange={e => setTitle(e.target.value)} /></label>
          <label>{t("explanationLabel")}<textarea lang="en" required maxLength={600} rows={3} value={explanation} className={inputStyle} onChange={e => setExplanation(e.target.value)} /></label>
          <label>{t("categoryLabel")}<select required value={category} className={inputStyle} onChange={e => setCategory(e.target.value)}>
            <option value="">{t("chooseCategory")}</option>{categories.map(c => <option key={c.key} value={c.key}>{categoryName(c.key)}</option>)}
          </select></label>
          {matches.length > 0 && <div>
            <h3 className="font-semibold">{t("similarHeading")}</h3>
            <p className="text-xs text-cz-3">{t("similarHint")}</p>
            <ul className="divide-y divide-cz-border">{matches.map(hit => <li className="flex items-center justify-between gap-2 py-1" key={hit.id}><span lang="en">{hit.title_en}</span><Follow itemId={hit.id} allowNew={hit.tab !== "done"} /></li>)}</ul>
          </div>}
        </>}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={publicName} disabled={busy || !player.handle} onChange={e => setPublicName(e.target.checked)} />{player.handle ? t("showName", { name: player.handle }) : t("showNameNoHandle")}</label>
        <div className="flex flex-wrap gap-2">
          {preview && <button className={secondary} type="button" disabled={busy} onClick={() => setPreview(false)}>{t("edit")}</button>}
          <button type="submit" className={buttonClass() + " min-h-11"} disabled={busy || !title.trim() || !explanation.trim() || !category}>{preview ? t("submit") : t("previewIdea")}</button>
        </div>
      </form>}
      {message && <p role="status" className="mt-3 text-sm">{message}</p>}
    </section>

    <section id="my-ideas" className="rounded-cz border border-cz-border bg-cz-card p-4">
      <h2 className="text-base font-semibold">{t("mineHeading")}</h2>
      <p className="text-xs text-cz-3">{t("mineHint")}</p>
      {!player.mine.length && <p className="mt-2 text-sm text-cz-2">{t("mineEmpty")}</p>}
      <ul className="divide-y divide-cz-border">{player.mine.map(idea => <li className="space-y-1 break-words py-3 text-sm" key={idea.id}>
        <h3 lang="en" className="font-semibold">{idea.title}</h3>
        <p className="text-cz-2">{STATUS_KEYS[idea.status] ? t(STATUS_KEYS[idea.status]) : idea.status} · {categoryName(idea.category)}</p>
        <p lang="en" className="whitespace-pre-wrap text-cz-2">{idea.explanation}</p>
        <p className="text-xs text-cz-3">{creditLabel(idea)}</p>
        {idea.issue && idea.date && <p className="text-xs text-cz-3">{t("issueDate", { issue: idea.issue, date: idea.date })}</p>}
        {idea.reason && <p lang="en" className="text-cz-2">{idea.reason}</p>}
        {idea.status === "needs_author_approval" && <button type="button" className={secondary} disabled={busy} onClick={() => approve(idea.id, idea.version)}>{t("approveRevision", { version: idea.version })}</button>}
        {idea.item_id && idea.status === "duplicate" && <Follow itemId={idea.item_id} allowNew={items.some(item => item.id === idea.item_id && item.status !== "shipped")} />}
      </li>)}</ul>
    </section>

    {player.follows.length > 0 && <section className="rounded-cz border border-cz-border bg-cz-card p-4">
      <h2 className="text-base font-semibold">{t("followingHeading")}</h2>
      <ul className="divide-y divide-cz-border">{player.follows.map(itemId => {
        const title = items.find(item => item.id === itemId)?.title_en;
        return <li key={itemId} className="flex items-center justify-between gap-2 py-1 text-sm">
          {title ? <span lang="en">{title}</span> : <span>{t("followedFallback")}</span>}<Follow itemId={itemId} />
        </li>;
      })}</ul>
    </section>}
  </div>;
}

/** Fanen "Ideas" i roadmap-fanelisten. Skjult, når kontakten er slukket eller spilleren ikke har adgang. */
export function PlayerIdeasTab({ label }: { label: string }) {
  const { visible } = usePlayerIdeasTab();
  if (!visible) return null;
  return <Tab value="ideas">{label}</Tab>;
}

/** Et link til ?tab=ideas uden adgang falder tilbage til Plan, når vi ved, at fanen ikke vises. */
export function PlayerIdeasTabGuard({ tab, onFallback }: { tab: string; onFallback: () => void }) {
  const { ready, visible } = usePlayerIdeasTab();
  useEffect(() => {
    if (tab === "ideas" && ready && !visible) onFallback();
  }, [tab, ready, visible, onFallback]);
  return null;
}
