import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PUBLIC_ROADMAP_CATEGORIES as categories, roadmapCategoryLabel } from "../../lib/roadmapVoting.js";
import { controlClass } from "../ui/fieldStyles.js";
import { similarPublicIdeas, type RoadmapItem } from "../../lib/roadmapModel.ts";
import { buttonClass } from "../ui/buttonStyles.js";
import { usePlayerIdeasFlag } from "../../lib/usePlayerIdeasFlag.ts";
import { loadPublicIdeas, loadPlayerIdeas, findSubmittedIdea, submitIdea, approveIdea, setIdeaFollow, type PlayerState, type PrivateIdea, type PublicIdea } from "../../lib/playerIdeas.ts";

const secondary = buttonClass({ variant: "secondary", size: "sm" }) + " min-h-11 min-w-11";
const inputStyle = controlClass() + " mt-1 block min-h-11";
const categoryName = (key: string) => roadmapCategoryLabel(key, "en") || key;
const blankState: PlayerState = { eligible: false, handle: "", mine: [], follows: [] };
const IdeasContext = createContext<{
  enabled: boolean; userId: string | null; player: PlayerState; cards: PublicIdea[]; reload: () => void;
}>({ enabled: false, userId: null, player: blankState, cards: [], reload: () => {} });

// #6923: kontakten player_ideas_6923 styrer hele spillerfladen. Slukket kaldes ingen idé-RPC'er.
export function PlayerIdeasProvider({ userId, children }: { userId: string | null; children: ReactNode }) {
  const enabled = usePlayerIdeasFlag();
  return <AccountIdeas key={userId ?? "guest"} enabled={enabled} userId={userId}>{children}</AccountIdeas>;
}

function AccountIdeas({ enabled, userId, children }: { enabled: boolean; userId: string | null; children: ReactNode }) {
  const [player, setPlayer] = useState(blankState);
  const [cards, setCards] = useState<PublicIdea[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadPublicIdeas().then(rows => { if (active) setCards(rows); }).catch(() => {});
    if (userId) loadPlayerIdeas().then(next => {
      if (active) setPlayer(next);
    }).catch(() => { if (active) setPlayer(blankState); });
    return () => { active = false; };
  }, [enabled, revision, userId]);
  return <IdeasContext.Provider value={{ enabled, userId, player, cards, reload: () => setRevision(n => n + 1) }}>{children}</IdeasContext.Provider>;
}

function Follow({ itemId, allowNew = true }: { itemId: string; allowNew?: boolean }) {
  const { player, reload } = useContext(IdeasContext);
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
  return <span className="flex flex-wrap items-center gap-2">
    <button type="button" className={secondary} aria-pressed={following} disabled={busy} onClick={changeFollow}>{following ? "Unfollow" : "Follow"}</button>
    {error && <span role="alert">Couldn’t save. Try again.</span>}
  </span>;
}

export function CommunityIdeaDetails({ itemId, allowNewFollow = true }: { itemId: string; allowNewFollow?: boolean }) {
  const { enabled, cards } = useContext(IdeasContext);
  if (!enabled) return null;
  const card = cards.find(row => row.item_id === itemId);
  if (!card) return null;
  return <div lang="en" className="mt-1 space-y-1 break-words text-sm text-cz-2">
    <p className="text-xs text-cz-3"><span lang="da">Community-idé</span> · Submitted {card.submitted_at.slice(0, 10)} · {categoryName(card.category)}{card.handle && <> · {card.handle}</>}</p>
    <p>English · {card.explanation}</p>
    <Follow itemId={itemId} allowNew={allowNewFollow} />
  </div>;
}

const statusLabels: Record<string, string> = {
  received: "Received", needs_author_approval: "Needs your approval", voting: "Eligible for voting",
  planned: "Planned", live: "Live", duplicate: "Duplicate", not_selected: "Not selected",
};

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

function creditLabel(idea: PrivateIdea): string {
  if (!idea.public_name) return "Public manager name hidden";
  return idea.handle ? `Public manager name · ${idea.handle}` : "Public manager name sharing enabled";
}

export function PlayerIdeasPanel({ items, openMine = false }: { items: RoadmapItem[]; openMine?: boolean }) {
  const { i18n } = useTranslation("roadmap");
  const lang = i18n.language?.slice(0, 2);
  const { enabled, userId, player, reload } = useContext(IdeasContext);
  const [form, setForm] = useState(false);
  const [title, setTitle] = useState("");
  const [explanation, setExplanation] = useState("");
  const [category, setCategory] = useState("");
  const [publicName, setPublicName] = useState(false);
  // Persist only the token for this account. The database supplies the saved text and consent.
  const [requestId, setRequestId] = useState(() => pendingRequest(userId));
  const [needsCheck, setNeedsCheck] = useState(Boolean(requestId));
  const [showMine, setShowMine] = useState(false);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!enabled || (!player.eligible && !player.mine.length && !player.follows.length && !needsCheck)) return null;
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
        clearForm(); setShowMine(true); reload();
        setMessage(`Already received “${saved.title}”. ${creditLabel(saved)}.`);
      } else {
        // An earlier request can still commit after this read. Keep the same key for
        // any edit/retry so the database can resolve that race without a second idea.
        setNeedsCheck(false); setPreview(false); setPublicName(false); setForm(true);
        setMessage("No saved idea was found for this submission. Review your text and name preference before submitting again.");
      }
    } catch {
      setMessage("Couldn’t check this submission. Try checking again.");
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
      setMessage("Idea received."); reload();
    } catch {
      setNeedsCheck(true); setPreview(false); reload();
      setMessage("Couldn’t confirm submission. Check what was saved before editing or retrying.");
    }
    finally { setBusy(false); }
  }
  async function approve(id: string, version: number) {
    setBusy(true); setMessage("");
    try { await approveIdea(id, version); setMessage("Revision approved."); }
    catch { setMessage("Couldn’t approve this revision. Review the current version."); }
    finally { reload(); setBusy(false); }
  }
  return <section lang="en" className="mb-4 rounded-cz border border-cz-border p-4 text-cz-1">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Community ideas{lang !== "en" && <span className="ml-2 text-xs font-normal text-cz-3">English fallback</span>}</h2>
      {player.eligible && !needsCheck && <button type="button" className={secondary} aria-expanded={form} disabled={busy} onClick={() => { setForm(!form); setMessage(""); }}>{form ? "Close form" : "Suggest an idea"}</button>}
    </div>
    {needsCheck && <button type="button" className={secondary} disabled={busy} onClick={reconcile}>Check saved submission</button>}
    {player.eligible && form && !needsCheck && <form onSubmit={send} className="mt-3 grid max-w-xl gap-3 text-sm">
      {preview ? <div className="space-y-1 break-words rounded-cz border border-cz-border p-3">
        <h3 className="font-semibold">Public card preview</h3>
        <p className="text-xs text-cz-3"><span lang="da">Community-idé</span> · English · {categoryName(category)}{publicName && <> · {player.handle}</>}</p>
        <p className="font-semibold">{title}</p><p className="whitespace-pre-wrap">{explanation}</p>
      </div> : <>
        <label>Title in English<input required maxLength={120} value={title} className={inputStyle} onChange={e => setTitle(e.target.value)} /></label>
        <label>Short explanation in English<textarea required maxLength={600} rows={3} value={explanation} className={inputStyle} onChange={e => setExplanation(e.target.value)} /></label>
        <label>Suggested category<select required value={category} className={inputStyle} onChange={e => setCategory(e.target.value)}>
          <option value="">Choose a category</option>{categories.map(c => <option key={c.key} value={c.key}>{c.en}</option>)}
        </select></label>
        {matches.length > 0 && <div><h3 className="font-semibold">Similar public ideas</h3>
          <ul className="divide-y divide-cz-border">{matches.map(hit => <li className="flex items-center justify-between gap-2 py-1" key={hit.id}><span>{hit.title_en}</span><Follow itemId={hit.id} allowNew={hit.tab !== "done"} /></li>)}</ul>
        </div>}
      </>}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={publicName} disabled={busy || !player.handle} onChange={e => setPublicName(e.target.checked)} />Show my public manager name{player.handle && <> ({player.handle})</>}</label>
      <div className="flex flex-wrap gap-2">
        {preview && <button className={secondary} type="button" disabled={busy} onClick={() => setPreview(false)}>Edit</button>}
        <button type="submit" className={buttonClass() + " min-h-11"} disabled={busy || !title.trim() || !explanation.trim() || !category}>{preview ? "Submit for review" : "Preview idea"}</button>
      </div>
    </form>}
    <details open={openMine || showMine || undefined} className="mt-2 border-t border-cz-border">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{lang === "da" ? <span lang="da">Mine idéer · Privat</span> : "My ideas · Private"}</summary>
      {!player.mine.length && <p className="text-sm text-cz-2">You haven’t submitted an idea yet.</p>}
      <ul className="divide-y divide-cz-border">{player.mine.map(idea => <li className="space-y-1 break-words py-3 text-sm" key={idea.id}>
        <h3 className="font-semibold">{idea.title}</h3>
        <p>{statusLabels[idea.status] ?? idea.status} · {categoryName(idea.category)}</p>
        <p className="whitespace-pre-wrap text-cz-2">{idea.explanation}</p>
        <p className="text-xs text-cz-3">{creditLabel(idea)}</p>
        {idea.issue && idea.date && <p>Issue #{idea.issue} · {idea.date}</p>}
        {idea.reason && <p>{idea.reason}</p>}
        {idea.status === "needs_author_approval" && <button type="button" className={secondary} disabled={busy} onClick={() => approve(idea.id, idea.version)}>Approve this exact revision ({idea.version})</button>}
        {idea.item_id && idea.status === "duplicate" && <Follow itemId={idea.item_id} allowNew={items.some(item => item.id === idea.item_id && item.status !== "shipped")} />}
      </li>)}</ul>
      {player.follows.length > 0 && <><h3 className="mt-3 font-semibold">Following</h3><ul>{player.follows.map(itemId => <li key={itemId} className="flex items-center justify-between gap-2 py-1 text-sm">{items.find(item => item.id === itemId)?.title_en ?? "Previously followed idea"}<Follow itemId={itemId} /></li>)}</ul></>}
    </details>
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </section>;
}
