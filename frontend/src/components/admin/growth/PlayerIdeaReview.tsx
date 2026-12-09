import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { authHeaders, supabase } from "../../../lib/supabase";
import { apiFetch } from "../../../lib/apiFetch.ts";
import { ROADMAP_CATEGORIES } from "../../../lib/roadmapCategories";
import type { ScoreRow } from "../../../lib/roadmapAdminModel";
import { buttonClass } from "../../ui/buttonStyles";
import { controlClass } from "../../ui/fieldStyles";

const statusLabels = {
  received: "Modtaget",
  needs_author_approval: "Afventer forfatterens godkendelse",
  voting: "Til afstemning",
  planned: "Planlagt",
  live: "Live",
  duplicate: "Dublet",
  not_selected: "Ikke udvalgt",
  archived: "Arkiveret",
};
type Status = keyof typeof statusLabels;
type Row = {
  id: string;
  version: number;
  status: Status;
  title: string;
  explanation: string;
  category: string;
  reason?: string;
  submitted_at: string;
  issue?: number;
  date?: string;
};
type Action = "correct" | "propose" | "voting" | "duplicate" | "not_selected" | "planned" | "live" | "archive";
const actionLabels: Record<Action, string> = {
  correct: "Ret mellemrum eller kategori",
  propose: "Bed forfatteren godkende ændringen",
  voting: "Godkend til offentlig afstemning",
  duplicate: "Registrér som dublet",
  not_selected: "Registrér som ikke udvalgt",
  planned: "Registrér som planlagt",
  live: "Bekræft leveret til spillerne",
  archive: "Arkivér det offentlige kort",
};
const allowedActions: Partial<Record<Status, Action[]>> = {
  received: ["voting", "propose", "correct", "duplicate", "not_selected"],
  needs_author_approval: ["propose", "duplicate", "not_selected"],
  voting: ["planned", "archive"],
  planned: ["live", "archive"],
};
type Payload = Record<string, unknown>;
const control = controlClass() + " min-h-11";
const secondary = buttonClass({ variant: "secondary" }) + " min-h-11";

function ReviewForm({ row, cards, flags, onSave, busy }: {
  row: Row; cards: ScoreRow[]; flags: { key: string }[]; busy: boolean; onSave: (action: Action, payload: Payload) => void;
}) {
  const [action, setAction] = useState<Action | "">("");
  const [title, setTitle] = useState(row.title);
  const [explanation, setExplanation] = useState(row.explanation);
  const [category, setCategory] = useState(row.category);
  const [reason, setReason] = useState("");
  const [canonical, setCanonical] = useState("");
  const [issue, setIssue] = useState("");
  const [date, setDate] = useState("");
  const [releaseFlag, setReleaseFlag] = useState("");
  const [confirmedLive, setConfirmedLive] = useState(false);
  const actions = allowedActions[row.status] ?? [];
  const normalized = (value: string) => value.trim().replace(/\s+/g, " ");
  const needsProposal = action === "correct" && (normalized(title) !== normalized(row.title) || normalized(explanation) !== normalized(row.explanation));
  const editing = action === "correct" || action === "propose";
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!action || busy || needsProposal) return;
    let payload: Payload = {};
    if (editing) payload = { title: title.trim(), explanation: explanation.trim(), category };
    if (action === "duplicate") payload = { item_id: canonical, reason: reason.trim() };
    if (action === "not_selected" || action === "archive") payload = { reason: reason.trim() };
    if (action === "planned") payload = { issue: Number(issue), date, flag_key: releaseFlag || null };
    if (action === "live") {
      if (!confirmedLive) return;
      payload = { player_live: true };
    }
    onSave(action, payload);
  }
  return <div className="space-y-3 border-t border-cz-border py-3">
    <h4 className="break-words font-semibold text-cz-1" lang="en">{row.title}</h4>
    <p className="text-xs text-cz-3">Engelsk · {statusLabels[row.status]} · v{row.version} · {row.submitted_at.slice(0, 10)}</p>
    <p lang="en" className="whitespace-pre-wrap break-words text-sm text-cz-2">{row.explanation}</p>
    <p className="text-xs text-cz-3">{ROADMAP_CATEGORIES.find((c) => c.key === row.category)?.label ?? row.category}</p>
    {row.issue && <p className="text-xs text-cz-3">Issue #{row.issue} · {row.date}</p>}
    {row.reason && <p className="text-sm text-cz-2">Privat begrundelse · {row.reason}</p>}
    {actions.length > 0 && <form className="max-w-xl space-y-3" onSubmit={submit}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <div><label className="block text-sm" htmlFor="idea-review-action">Handling</label>
          <select id="idea-review-action" className={control} value={action} onChange={(e) => setAction(e.target.value as Action | "")}>
            <option value="">Vælg handling</option>
            {actions.map((a) => <option key={a} value={a}>{actionLabels[a]}</option>)}
          </select>
        </div>
        {editing && <>
          <label className="block text-sm">Engelsk titel<input className={control} required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="block text-sm">Engelsk forklaring<textarea rows={3} className={control} required maxLength={600} value={explanation} onChange={(e) => setExplanation(e.target.value)} /></label>
          <label className="block text-sm">Kategori<select className={control} value={category} onChange={(e) => setCategory(e.target.value)}>
            {ROADMAP_CATEGORIES.filter((c) => !c.internal).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select></label>
          {needsProposal && <p role="status" className="text-sm text-cz-2">Ændret ordlyd skal godkendes af forfatteren. Vælg “Bed forfatteren godkende ændringen”.</p>}
        </>}
        {action === "duplicate" && <label className="block text-sm">Tilhørende offentlige kort<select className={control} required value={canonical} onChange={(e) => setCanonical(e.target.value)}>
          <option value="">Vælg kort</option>
          {cards.filter((c) => c.approved === true && c.category !== "growth" && ["active", "planned", "in_progress", "shipped"].includes(c.status)).map((c) => <option key={c.item_id} value={c.item_id}>{c.title_en}</option>)}
        </select></label>}
        {action === "archive" && <p className="text-sm text-cz-2">Kortet fjernes fra den offentlige roadmap, følgerne fjernes, og forfatteren får besked. Begrundelsen ser kun forfatteren.</p>}
        {(action === "duplicate" || action === "not_selected" || action === "archive") && <label className="block text-sm">Privat begrundelse til forfatteren<textarea className={control} required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        {action === "planned" && <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">Issue-nummer<input className={control} type="number" min={1} required value={issue} onChange={(e) => setIssue(e.target.value)} /></label>
          <label className="block text-sm">Planlagt dato<input className={control} type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>}
        {action === "planned" && flags.length > 0 && <label className="block text-sm">Udrulningsflag (valgfrit)
          <select className={control} value={releaseFlag} onChange={(e) => setReleaseFlag(e.target.value)}>
            <option value="">Intet flag</option>
            {flags.map((flag) => <option key={flag.key} value={flag.key}>{flag.key}</option>)}
          </select>
        </label>}
        {action === "live" && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" required checked={confirmedLive} onChange={(e) => setConfirmedLive(e.target.checked)} />Jeg har verificeret, at funktionen er live for spillerne.</label>}
        {action && <button className={secondary} disabled={needsProposal} type="submit">{actionLabels[action]}</button>}
      </fieldset>
    </form>}
  </div>;
}

type LegacyCard = { item_id: string; title: string; status: string };
type RpcReply = { data: unknown; error: { message: string } | null };
type ReviewClient = { rpc: (name: string, args?: Payload) => PromiseLike<RpcReply> };
// Local proposal RPCs are absent from the checked-in, production-generated types.
const reviewClient = supabase as unknown as ReviewClient;

export default function PlayerIdeaReview({ cards, flags, onRoadmapChange }: {
  cards: ScoreRow[]; flags: { key: string }[]; onRoadmapChange: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [legacy, setLegacy] = useState<LegacyCard[]>([]);
  const [liveItem, setLiveItem] = useState("");
  const [attested, setAttested] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!open) return;
    let current = true;
    async function load() {
      setLoading(true);
      setError("");
      try {
        const { data, error: failure } = await reviewClient.rpc("player_ideas", { action: "review", payload: {} });
        if (failure) throw new Error(failure.message);
        if (current) setRows((data ?? []) as Row[]);
        const headers = await authHeaders();
        const legacyResult = headers && await apiFetch("/api/admin/roadmap/legacy-ideas", { headers });
        const cards = legacyResult && legacyResult.ok ? (legacyResult.data as { cards?: LegacyCard[] } | null)?.cards : null;
        if (current) {
          setLegacy(Array.isArray(cards) ? cards : []);
          if (!legacyResult || !legacyResult.ok) setError("Kunne ikke hente fulgte kort til leveringskontrol.");
        }
      } catch {
        if (current) {
          setRows([]);
          setLegacy([]);
          setError("Kunne ikke hente idéerne. Prøv at genindlæse.");
        }
      } finally {
        if (current) setLoading(false);
      }
    }
    void load();
    return () => { current = false; };
  }, [open, reload]);
  async function confirmLegacy(event: FormEvent) {
    event.preventDefault();
    if (busy || !attested || !legacy.some((card) => card.item_id === liveItem)) return;
    setBusy(true);
    setError("");
    try {
      const headers = await authHeaders();
      if (!headers) throw new Error("Missing session");
      const result = await apiFetch("/api/admin/roadmap/legacy-ideas/confirm-live", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: liveItem, playersLive: attested }),
      });
      if (!result.ok) throw new Error("Legacy delivery confirmation failed");
      setLiveItem("");
      setAttested(false);
      setReload((n) => n + 1);
    } catch {
      setError("Leveringen kunne ikke bekræftes. Genindlæs kortene før næste forsøg.");
    } finally {
      setBusy(false);
    }
  }
  const row = rows.find((r) => r.id === selected);
  async function save(action: Action, payload: Payload) {
    if (!row || busy) return;
    setBusy(true);
    setError("");
    try {
      const { error: failure } = await reviewClient.rpc("player_ideas", {
        action: "moderate", payload: { id: row.id, version: row.version, decision: action, ...payload },
      });
      if (failure) throw new Error(failure.message);
      setReload((n) => n + 1);
      await onRoadmapChange();
    } catch {
      setError("Handlingen kunne ikke bekræftes. Genindlæs den aktuelle version, før du prøver igen.");
    } finally {
      setBusy(false);
    }
  }
  return <section className="rounded-cz border border-cz-border bg-cz-card px-4" aria-label="Spilleridéer">
    <button className="flex min-h-11 w-full items-center justify-between gap-3 text-start font-semibold text-cz-1" type="button"
      aria-expanded={open} disabled={busy} onClick={() => setOpen((v) => !v)}>
      Spilleridéer <span aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
    {open && <div className="space-y-3 pb-4">
      <button className={secondary} type="button" disabled={loading || busy} onClick={() => setReload((n) => n + 1)}>Genindlæs spilleridéer</button>
      {!loading && legacy.length > 0 && <form onSubmit={confirmLegacy} className="max-w-xl space-y-2 border-t border-cz-border pt-3">
        <label htmlFor="idea-legacy-card" className="block text-sm">Fulgte roadmap-kort til leveringskontrol</label>
        <select id="idea-legacy-card" className={control} required disabled={busy} value={liveItem} onChange={(e) => { setLiveItem(e.target.value); setAttested(false); }}>
          <option value="">Vælg kort</option>
          {legacy.map((card) => <option key={card.item_id} value={card.item_id}>{card.title}</option>)}
        </select>
        {liveItem && <>
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" required disabled={busy} checked={attested} onChange={(e) => setAttested(e.target.checked)} />Jeg har verificeret, at dette kort er live for spillerne.</label>
          <button type="submit" disabled={busy || !attested} className={secondary}>Bekræft kortets levering</button>
        </>}
      </form>}
      {error && <p role="alert" className="text-sm text-cz-danger">{error}</p>}
      {loading ? <p role="status">Henter idéer…</p> : rows.length > 0 ? <>
        <div className="max-w-xl"><label className="block text-sm" htmlFor="idea-review-selection">Vælg idé</label>
          <select id="idea-review-selection" className={control} value={selected} disabled={busy} onChange={(e) => { setSelected(e.target.value); setError(""); }}>
            <option value="">Vælg indsendelse</option>
            {rows.map((r) => <option key={r.id} value={r.id}>{r.title} · {statusLabels[r.status]}</option>)}
          </select>
        </div>
        {row && <ReviewForm key={row.id + "/" + row.version} row={row} cards={cards} flags={flags} busy={busy} onSave={save} />}
      </> : !error && <p className="text-sm text-cz-3">Ingen indsendte idéer.</p>}
    </div>}
  </section>;
}
