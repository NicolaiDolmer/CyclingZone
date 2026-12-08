import { useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../lib/apiFetch.ts";
import { authHeaders, supabase } from "../../lib/supabase";
import { capturePosthogEvent } from "../../lib/posthogCapture.ts";
import { SearchIcon } from "../ui/icons";

type Rider = { id: string; firstname: string; lastname: string };
type Team = { id: string; name: string };
type Results = { riders: Rider[]; teams: Team[] };

// #9153 (ejer 4/12): feltet står bag menuens lup. Det får fokus, når det åbnes,
// og Escape lukker det igen (fokus tilbage til lupen, se Layout).
export default function SidebarSearch({ onNavigate, onClose }: { onNavigate: () => void; onClose?: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const generation = useRef(0);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = query.trim();
    if (term.length < 2) return;
    const current = ++generation.current;
    setState("loading");
    setResults(null);

    try {
      const headers = await authHeaders({ json: false });
      if (!headers) throw new Error("Missing session");
      const params = new URLSearchParams({ q: term, limit: "5", sort: "lastname", order: "asc" });
      const teamPattern = "%" + term.replace(/[\\%_*]/g, "\\$&") + "%";
      const [riders, teams] = await Promise.all([
        apiFetch("/api/riders?" + params, { headers }, { source: "sidebar-rider-search" }),
        supabase.from("teams").select("id, name").ilike("name", teamPattern).order("name").limit(5),
      ]);
      const riderResults = (riders.data as { riders?: Rider[] } | null)?.riders;
      if (!riders.ok || !Array.isArray(riderResults) || teams.error) throw new Error("Search failed");
      if (current !== generation.current) return;
      setResults({ riders: riderResults, teams: teams.data ?? [] });
      // #9081: hvad spillerne leder efter uden at finde det. Aldrig selve
      // teksten (samme regel som table_control_used), kun laengde og flade.
      if (riderResults.length === 0 && (teams.data ?? []).length === 0) {
        capturePosthogEvent("search_no_results", { surface: "sidebar", term_length: term.length });
      }
      setState("idle");
    } catch {
      if (current === generation.current) setState("error");
    }
  }

  const resultCount = (results?.riders.length ?? 0) + (results?.teams.length ?? 0);

  return (
    <search className="mx-2 mb-2 px-3 py-1"
      onKeyDown={(event) => {
        if (event.key === "Escape" && onClose) {
          event.stopPropagation();
          onClose();
        }
      }}>
      <form onSubmit={search}>
        <label htmlFor={id} className="mb-1 block text-xs text-cz-sidebar-2">{t("sidebar.searchLabel")}</label>
        <div className="flex items-center rounded-cz border border-cz-sidebar-border focus-within:border-cz-sidebar-2">
          <input id={id} type="search" value={query} minLength={2} maxLength={80} autoFocus={Boolean(onClose)}
            autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onChange={(event) => {
              generation.current += 1;
              setQuery(event.target.value);
              setResults(null);
              setState("idle");
            }}
            className="min-w-0 flex-1 bg-transparent px-2 py-2 text-base text-cz-sidebar-1 focus-visible:outline focus-visible:outline-1" />
          <button type="submit" disabled={query.trim().length < 2} aria-label={t("sidebar.searchSubmit")}
            className="grid min-h-9 min-w-9 shrink-0 place-items-center text-cz-sidebar-1 hover:bg-cz-sidebar-hover disabled:opacity-50">
            <SearchIcon size={16} />
          </button>
        </div>
      </form>
      <div role="status" className="text-xs text-cz-sidebar-2">
        {state === "loading" && t("actions.loading")}
        {state === "error" && t("sidebar.searchError")}
        {results && resultCount === 0 && t("sidebar.searchEmpty")}
        {results && resultCount > 0 && <span className="sr-only">{t("sidebar.searchFound", { count: resultCount })}</span>}
      </div>
      {results && resultCount > 0 && (
        <ul className="mt-1 text-sm text-cz-sidebar-1">
          {results.riders.map((rider) => (
            <li key={"rider:" + rider.id}><Link to={"/riders/" + rider.id} onClick={onNavigate}
              className="flex items-center gap-2 rounded-cz px-2 py-2 hover:bg-cz-sidebar-hover">
              <span className="min-w-0 flex-1 break-words">{rider.firstname} {rider.lastname}</span>
              <span className="text-xs text-cz-sidebar-2">{t("sidebar.searchRider")}</span>
            </Link></li>
          ))}
          {results.teams.map((team) => (
            <li key={"team:" + team.id}><Link to={"/teams/" + team.id} onClick={onNavigate}
              className="flex items-center gap-2 rounded-cz px-2 py-2 hover:bg-cz-sidebar-hover">
              <span className="min-w-0 flex-1 break-words">{team.name}</span>
              <span className="text-xs text-cz-sidebar-2">{t("sidebar.searchTeam")}</span>
            </Link></li>
          ))}
        </ul>
      )}
    </search>
  );
}
