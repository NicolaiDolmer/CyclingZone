import { useState, useEffect } from "react";
import { supabase } from "../../lib/supabase";
import { formatCz } from "../../lib/marketValues";
import SeasonCycleSection from "../../components/admin/SeasonCycleSection";
import DeadlineReadinessSection from "../../components/admin/DeadlineReadinessSection";
import AdminSection from "../../components/admin/shared/AdminSection";
import AdminMessageBanner from "../../components/admin/shared/AdminMessageBanner";
import { adminErrorMessage, readAdminJson, useAdminAuth } from "../../components/admin/shared/useAdminAuth";
import { apiFetch } from "../../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej; readAdminJson tager begge former
import { useTableSort } from "../../lib/useTableSort.js";
import SortableTh from "../../components/ui/SortableTh.jsx";
import { formatSeasonEndedToast } from "../../components/admin/shared/seasonEndedToast.js";

const API = import.meta.env.VITE_API_URL;

// Sæson-transition preview — sorterbare kolonner (#2294). Default-sort er den
// gamle hardkodede rækkefølge (division, dernæst rang), nu som en almindelig
// sort-kolonne kolonner kan overstyre i stedet for en fast .sort()-kald.
const SEASON_PREVIEW_SORT_ACCESSORS = {
  team: (row) => row.team_name ?? null,
  rank: (row) => (row.division ?? 99) * 1000 + (row.current_rank ?? 99),
  balance: (row) => row.current_balance ?? null,
  sponsor: (row) => row.next_season_sponsor ?? null,
  interest: (row) => (row.loan_interest > 0 ? row.loan_interest : null),
  salary: (row) => row.salary_deduction ?? null,
  balance_after: (row) => row.balance_after ?? null,
  emergency_loan: (row) => (row.needs_emergency_loan ? row.emergency_loan_amount ?? null : null),
  satisfaction: (row) => row.board_satisfaction ?? null,
};
// Beløbskolonner + tilfredshed viser "bedst/størst øverst" ved første klik.
const SEASON_PREVIEW_DESC_FIRST_KEYS = new Set([
  "balance", "sponsor", "interest", "salary", "balance_after", "emergency_loan", "satisfaction",
]);

export default function AdminSeasonTab() {
  const { getAuth, showMsg, msg } = useAdminAuth();
  const [seasons, setSeasons] = useState([]);
  const [window_, setWindow_] = useState(null);
  const [auctionConfig, setAuctionConfig] = useState(null);
  const [activeAuctions, setActiveAuctions] = useState([]);
  const [closesAtInput, setClosesAtInput] = useState("");
  const [seasonForm, setSeasonForm] = useState({ number: "", race_days_total: 60 });
  const [previewSeason, setPreviewSeason] = useState("");
  const [seasonPreview, setSeasonPreview] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loading, setLoading] = useState({});
  // #2449 — kalender-generator (reproducerbar per-division-generering).
  const [calSeasonId, setCalSeasonId] = useState("");
  const [calPreview, setCalPreview] = useState(null);
  const [calResult, setCalResult] = useState(null);

  function setLoad(k, v) { setLoading(l => ({ ...l, [k]: v })); }

  const {
    rows: sortedSeasonPreview, sort: seasonPreviewSort, sortDir: seasonPreviewSortDir, handleSort: handleSeasonPreviewSort,
  } = useTableSort(seasonPreview || [], SEASON_PREVIEW_SORT_ACCESSORS, {
    initialSort: "rank", initialDir: "asc", descFirstKeys: SEASON_PREVIEW_DESC_FIRST_KEYS,
  });

  async function loadActiveAuctions() {
    try {
      const res = await apiFetch(`${API}/api/admin/auctions/active`, { headers: await getAuth() });
      const data = res.data || {}; // #5242: apiFetch parser allerede, giver null i stedet for en kastet parse-fejl
      if (res.ok) setActiveAuctions(data.auctions || []);
    } catch { /* silent */ }
  }

  async function loadData() {
    const [s, w, ac] = await Promise.all([
      supabase.from("seasons").select("*").order("number", { ascending: false }),
      supabase.from("transfer_windows").select("*").order("created_at", { ascending: false }).limit(1).single(),
      supabase.from("auction_timing_config").select("*").eq("id", 1).single(),
    ]);
    setSeasons(s.data || []);
    setWindow_(w.data || null);
    setAuctionConfig(ac.data || null);
    loadActiveAuctions();
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps -- loadData only on mount; handlers call it explicitly
  useEffect(() => { loadData(); }, []);

  useEffect(() => {
    if (window_?.closes_at) {
      const d = new Date(window_.closes_at);
      const pad = n => String(n).padStart(2, "0");
      setClosesAtInput(`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }
  }, [window_?.closes_at]);

  async function handleCreateSeason(e) {
    e.preventDefault(); setLoad("season", true);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons`, {
        method: "POST", headers: await getAuth(),
        body: JSON.stringify({ number: parseInt(seasonForm.number), race_days_total: parseInt(seasonForm.race_days_total) }),
      });
      const data = await readAdminJson(res);
      if (res.ok) { showMsg(`✅ Sæson ${data.number} oprettet`); loadData(); }
      else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad("season", false);
    }
  }

  async function handleSeasonAction(seasonId, action) {
    if (action === "end" && !confirm("Afslut sæson? Dette kører divisionsbonus, op/nedrykning (aktiv fra sæson 1) og board-eval. Løn + renter trækkes IKKE her — det er flyttet til næste sæsons start (v3.78).")) return;
    setLoad(`${action}_${seasonId}`, true);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons/${seasonId}/${action}`, {
        method: "POST", headers: await getAuth(),
      });
      const data = await readAdminJson(res);
      if (res.ok) {
        if (action === "end") showMsg(...formatSeasonEndedToast(data.season_ended_notifications));
        else showMsg("✅ Sæson startet");
      } else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      loadData();
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad(`${action}_${seasonId}`, false);
    }
  }

  async function handleRebuildStandings(seasonId) {
    if (!confirm("Genberegn standings for denne sæson ud fra gemte løbsresultater?")) return;
    setLoad(`rebuild_${seasonId}`, true);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons/${seasonId}/rebuild-standings`, {
        method: "POST", headers: await getAuth(),
      });
      const data = await readAdminJson(res);
      if (res.ok) {
        const warning = data.start_date_missing ? " Advarsel: sæsonen mangler stadig startdato i databasen." : "";
        showMsg(`✅ Standings genberegnet for ${data.rows_updated} hold.${warning}`);
      } else {
        showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      }
      loadData();
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad(`rebuild_${seasonId}`, false);
    }
  }

  async function handleRederivePoints(seasonId) {
    if (!confirm("Genberegn point + præmiepenge på alle løbsresultater ud fra den aktuelle point-config? Rytternes markedsværdi opdateres samtidig. Allerede udbetalte løb røres ikke.")) return;
    setLoad(`rederive_${seasonId}`, true);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons/${seasonId}/rederive-points`, {
        method: "POST", headers: await getAuth(),
      });
      const data = await readAdminJson(res);
      if (res.ok) {
        const skipped = data.racesSkippedPaid ? ` ${data.racesSkippedPaid} udbetalte løb sprunget over.` : "";
        const riders = data.ridersUpdated ? ` Rytterværdier opdateret (${data.ridersUpdated} ryttere).` : "";
        showMsg(`✅ ${data.rowsUpdated} resultatrækker opdateret over ${data.racesProcessed} løb.${skipped}${riders}`);
      } else {
        showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      }
      loadData();
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad(`rederive_${seasonId}`, false);
    }
  }

  // #1996: toggleTransferWindow (åbn/luk vindue) fjernet — markedet er altid åbent,
  // så der er intet vindue at åbne/lukke, og backend-endpointerne er væk.

  async function updateClosesAt() {
    if (!closesAtInput) { showMsg("❌ Vælg en lukketid", "error"); return; }
    setLoad("closesAt", true);
    try {
      const res = await apiFetch(`${API}/api/admin/transfer-window/closes-at`, {
        method: "PUT", headers: await getAuth(),
        body: JSON.stringify({ closes_at: new Date(closesAtInput).toISOString() }),
      });
      const data = await readAdminJson(res);
      if (res.ok) showMsg("✅ Lukketid gemt");
      else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      loadData();
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad("closesAt", false);
    }
  }

  async function updateDeadlineDayOverride(override) {
    setLoad(`dd_${override}`, true);
    try {
      const res = await apiFetch(`${API}/api/admin/deadline-day/override`, {
        method: "PUT", headers: await getAuth(),
        body: JSON.stringify({ override }),
      });
      const data = await readAdminJson(res);
      if (res.ok) showMsg(`✅ Deadline Day: ${override}`);
      else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      loadData();
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad(`dd_${override}`, false);
    }
  }

  async function handleCancelAuction(auction) {
    const riderName = `${auction.rider?.firstname || ""} ${auction.rider?.lastname || ""}`.trim() || "rytter";
    const bidderCount = auction.unique_bidder_count || 0;
    if (!confirm(`Annullér auktion på ${riderName}?\n\n${bidderCount} budgivere notificeres. Bud frigives automatisk.`)) return;
    setLoad(`cancel_auction_${auction.id}`, true);
    try {
      const res = await apiFetch(`${API}/api/admin/auctions/${auction.id}/cancel`, {
        method: "POST", headers: await getAuth(),
      });
      const data = await readAdminJson(res);
      if (res.ok) { showMsg(`✅ ${data.message}`); loadActiveAuctions(); }
      else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad(`cancel_auction_${auction.id}`, false);
    }
  }

  // #2449: dry-run-preview af per-division-kalenderen — INGEN writes. Viser
  // pr.-pulje race-antal + tier/klasse-fordeling, så prestige-kaskaden (#2276:
  // div 4 må ikke arve div 1's monumenter) kan verificeres FØR "Generér".
  async function loadCalendarPreview() {
    if (!calSeasonId) { showMsg("Vælg en sæson", "error"); return; }
    setLoad("cal_preview", true);
    setCalResult(null);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons/${calSeasonId}/generate-calendar/preview`, { headers: await getAuth() });
      const data = await readAdminJson(res);
      if (res.ok) setCalPreview(data);
      else { setCalPreview(null); showMsg(`❌ ${adminErrorMessage(data, res)}`, "error"); }
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad("cal_preview", false);
    }
  }

  // #2449: ægte materialisering (races + stage-profiler + schedule). Idempotent —
  // gentagne kald indsætter kun manglende (pulje, løb)-par. Ejer-only knap.
  async function handleGenerateCalendar() {
    if (!calSeasonId) { showMsg("Vælg en sæson", "error"); return; }
    const raceCount = (calPreview?.pools || []).reduce((n, p) => n + (p.races?.length || 0), 0);
    if (!confirm(`Generér sæson-kalenderen? Dette indsætter ca. ${raceCount || "?"} løb (+ etape-profiler/schedule) for sæsonen. Kør altid preview først.`)) return;
    setLoad("cal_generate", true);
    try {
      const res = await apiFetch(`${API}/api/admin/seasons/${calSeasonId}/generate-calendar?dryRun=false`, {
        method: "POST", headers: await getAuth(),
      });
      const data = await readAdminJson(res);
      if (res.ok) {
        setCalResult(data);
        showMsg(`✅ Kalender genereret: ${data.racesInserted} løb, ${data.stageProfiles} profiler, ${data.stageSchedules} etape-tider`);
      } else {
        showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
      }
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoad("cal_generate", false);
    }
  }

  async function loadSeasonPreview() {
    if (!previewSeason) { showMsg("❌ Vælg en sæson", "error"); return; }
    setLoadingPreview(true);
    try {
      const res = await apiFetch(`${API}/api/admin/season-end-preview/${previewSeason}`, { headers: await getAuth() });
      const data = await readAdminJson(res);
      if (res.ok && data.sponsor_error) {
        // #9370 · uden den reelle sponsorberegning viser vi intet frem for forkerte tal.
        setSeasonPreview(null);
        showMsg(`Sponsorberegningen fejlede: ${data.sponsor_error}`, "error");
      } else if (res.ok) setSeasonPreview(data.preview);
      else showMsg(`❌ ${adminErrorMessage(data, res)}`, "error");
    } catch (e) {
      showMsg(`❌ Forbindelsen fejlede: ${e.message || "ukendt"}`, "error");
    } finally {
      setLoadingPreview(false);
    }
  }

  const windowOpen = window_?.status === "open";
  const statusColor = { upcoming: "text-cz-2", active: "text-cz-success", completed: "text-cz-3" };
  const statusLabel = { upcoming: "Kommende", active: "Aktiv", completed: "Afsluttet" };

  return (
    <>
      <AdminMessageBanner msg={msg} />

      <AdminSection title="🔄 Sæson-cyklus">
        <SeasonCycleSection getAuth={getAuth} onMsg={showMsg} />
      </AdminSection>

      <AdminSection title="🚦 Klar til deadline?">
        <DeadlineReadinessSection getAuth={getAuth} onMsg={showMsg} />
      </AdminSection>

      <AdminSection title="Deadline Day">
        {/* #1996: markedet er altid åbent — der er intet transfervindue at åbne/lukke,
            så Åbn/Luk-knappen + status-visningen er fjernet (den ville modsige altid-åben).
            Lukketid + Deadline Day-tilstand nedenfor hører til countdown-featuren, som
            behandles i en separat Deadline Day-opfølgning. */}
        <div className="bg-cz-subtle rounded-cz p-4 mb-3">
          <p className="text-cz-2 font-medium text-sm mb-2">Lukketidspunkt</p>
          <div className="flex items-center gap-2">
            <input
              type="datetime-local"
              value={closesAtInput}
              onChange={e => setClosesAtInput(e.target.value)}
              className="flex-1 px-3 py-2 border border-cz-border rounded-cz text-sm text-cz-1 bg-cz-card"
            />
            {windowOpen && (
              <button onClick={updateClosesAt} disabled={loading.closesAt}
                className="px-3 py-2 bg-cz-info-bg text-cz-info border border-cz-info/30 rounded-cz text-sm font-medium hover:bg-cz-info/20 disabled:opacity-50">
                {loading.closesAt ? "..." : "Gem"}
              </button>
            )}
          </div>
          <p className="text-cz-3 text-xs mt-1.5">
            {windowOpen ? "Opdater lukketid — aktiverer Deadline Day countdown automatisk." : "Udfyld inden vinduet åbnes for at sætte countdown."}
          </p>
        </div>

        <div className="bg-cz-subtle rounded-cz p-4 mb-3">
          <p className="text-cz-2 font-medium text-sm mb-2">Deadline Day tilstand</p>
          <div className="flex gap-2">
            {["auto", "on", "off"].map(mode => {
              const current = auctionConfig?.deadline_day_override || "auto";
              const labels = { auto: "Auto", on: "Tændt", off: "Slukket" };
              const active = current === mode;
              return (
                <button key={mode} onClick={() => updateDeadlineDayOverride(mode)}
                  disabled={loading[`dd_${mode}`] || active}
                  className={`px-3 py-1.5 rounded-cz text-sm font-medium border transition-all disabled:cursor-default
                    ${active
                      ? "bg-cz-sidebar text-white border-cz-sidebar"
                      : "bg-cz-card text-cz-2 border-cz-border hover:bg-cz-subtle"}`}>
                  {labels[mode]}
                </button>
              );
            })}
          </div>
          <p className="text-cz-3 text-xs mt-1.5">
            Auto = aktiveres 24t inden lukketid · Tændt = altid aktiv (test) · Slukket = deaktiveret
          </p>
          {auctionConfig?.deadline_day_override === "on" && (
            <p className="text-cz-accent-t text-xs mt-1 font-medium">⚠ Manuel tilstand aktiv — husk at sætte tilbage til Auto</p>
          )}
        </div>
      </AdminSection>

      <AdminSection title="Sæsoner">
        {seasons.length > 0 && (
          <div className="mb-4 flex flex-col gap-2">
            {seasons.map(s => (
              <div key={s.id} className="flex items-center justify-between bg-cz-subtle rounded-cz px-4 py-3">
                <div>
                  <span className="text-cz-1 font-medium text-sm">Sæson {s.number}</span>
                  <span className={`ms-3 text-xs ${statusColor[s.status]}`}>{statusLabel[s.status]}</span>
                  <p className="text-cz-3 text-xs mt-0.5 font-mono truncate">{s.id}</p>
                </div>
                <div className="flex gap-2">
                  {s.status !== "upcoming" && (
                    <button onClick={() => handleRederivePoints(s.id)} disabled={loading[`rederive_${s.id}`]}
                      title="Genberegn point + præmiepenge på løbsresultater ud fra den aktuelle point-config. Rytternes markedsværdi opdateres samtidig. Udbetalte løb røres ikke."
                      className="px-3 py-1.5 bg-cz-subtle text-cz-2 border border-cz-border rounded-cz text-xs disabled:opacity-50 hover:bg-cz-subtle hover:text-cz-1">
                      {loading[`rederive_${s.id}`] ? "..." : "↻ Point fra config"}
                    </button>
                  )}
                  {s.status !== "upcoming" && (
                    <button onClick={() => handleRebuildStandings(s.id)} disabled={loading[`rebuild_${s.id}`]}
                      className="px-3 py-1.5 bg-cz-subtle text-cz-2 border border-cz-border rounded-cz text-xs disabled:opacity-50 hover:bg-cz-subtle hover:text-cz-1">
                      {loading[`rebuild_${s.id}`] ? "..." : "↻ Standings"}
                    </button>
                  )}
                  {s.status === "upcoming" && (
                    <button onClick={() => handleSeasonAction(s.id, "start")} disabled={loading[`start_${s.id}`]}
                      className="px-3 py-1.5 bg-cz-success-bg text-cz-success border border-cz-success/30 rounded-cz text-xs disabled:opacity-50">
                      {loading[`start_${s.id}`] ? "..." : "▶ Start"}
                    </button>
                  )}
                  {s.status === "active" && (
                    <button onClick={() => handleSeasonAction(s.id, "end")} disabled={loading[`end_${s.id}`]}
                      className="px-3 py-1.5 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-xs disabled:opacity-50">
                      {loading[`end_${s.id}`] ? "..." : "⏹ Afslut"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <form onSubmit={handleCreateSeason} className="flex gap-3 flex-wrap">
          <div>
            <label className="block text-cz-3 text-xs mb-1">Sæsonnummer</label>
            <input type="number" required placeholder="1" value={seasonForm.number}
              onChange={e => setSeasonForm(f => ({ ...f, number: e.target.value }))}
              className="bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm w-28 focus:outline-hidden focus:border-cz-accent" />
          </div>
          <div>
            <label className="block text-cz-3 text-xs mb-1">Løbsdage</label>
            <input type="number" value={seasonForm.race_days_total}
              onChange={e => setSeasonForm(f => ({ ...f, race_days_total: e.target.value }))}
              className="bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm w-28 focus:outline-hidden focus:border-cz-accent" />
          </div>
          <div className="flex items-end">
            <button type="submit" disabled={loading.season}
              className="px-4 py-2 bg-cz-accent text-cz-on-accent font-bold rounded-cz text-sm hover:brightness-110 disabled:opacity-50">
              {loading.season ? "..." : "Opret sæson"}
            </button>
          </div>
        </form>
      </AdminSection>

      <AdminSection title="Kalender-generator (#2449)">
        <p className="text-cz-3 text-xs mb-3">
          Genererer løbsprogrammet for ALLE fire divisioner (reproducerbar, deterministisk pr. sæson) — respekterer prestige-kaskaden pr. tier (#2276). Preview er ren læsning; Generér skriver races + etape-profiler + schedule (idempotent — gentagne kald indsætter kun manglende løb).
        </p>
        <div className="flex gap-3 mb-4 flex-wrap">
          <div className="flex-1">
            <label className="block text-cz-3 text-xs mb-1">Vælg sæson</label>
            <select value={calSeasonId} onChange={e => { setCalSeasonId(e.target.value); setCalPreview(null); setCalResult(null); }}
              className="w-full bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm focus:outline-hidden">
              <option value="">Vælg sæson...</option>
              {seasons.map(s => <option key={s.id} value={s.id}>Sæson {s.number} ({s.status})</option>)}
            </select>
          </div>
          <div className="flex items-end gap-2">
            <button onClick={loadCalendarPreview} disabled={loading.cal_preview || !calSeasonId}
              className="px-4 py-2 bg-cz-subtle text-cz-2 border border-cz-border rounded-cz text-sm hover:bg-cz-subtle hover:text-cz-1 disabled:opacity-50">
              {loading.cal_preview ? "Indlæser..." : "Preview (dry-run)"}
            </button>
            <button onClick={handleGenerateCalendar} disabled={loading.cal_generate || !calPreview}
              title={!calPreview ? "Kør preview først" : undefined}
              className="px-4 py-2 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-sm font-medium hover:brightness-110 disabled:opacity-50">
              {loading.cal_generate ? "Genererer..." : "Generér kalender"}
            </button>
          </div>
        </div>

        {calPreview && (
          <div className="overflow-x-auto rounded-cz border border-cz-border mb-2">
            <table data-sort-exempt="admin dry-run preview, altid kort og pulje-ordnet" className="w-full text-xs min-w-[640px]">
              <thead>
                <tr className="border-b border-cz-border">
                  <th className="px-3 py-2 text-left">Pulje</th>
                  <th className="px-3 py-2 text-right">Tier</th>
                  <th className="px-3 py-2 text-right">Løb</th>
                  <th className="px-3 py-2 text-right">Løbsdage</th>
                  <th className="px-3 py-2 text-right">Etapeløb</th>
                  <th className="px-3 py-2 text-left">Klasser</th>
                </tr>
              </thead>
              <tbody>
                {calPreview.pools.map(p => (
                  <tr key={p.leagueDivisionId} className="border-b border-cz-border">
                    <td className="px-3 py-2 text-cz-1">{p.label || `#${p.leagueDivisionId}`}</td>
                    <td className="px-3 py-2 text-right text-cz-2">{p.tier}</td>
                    <td className="px-3 py-2 text-right font-mono">{p.races.length}</td>
                    <td className="px-3 py-2 text-right font-mono">{p.totalRaceDays}</td>
                    <td className="px-3 py-2 text-right font-mono">{p.stageRaceCount}</td>
                    <td className="px-3 py-2 text-cz-3">{p.raceClasses.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(calPreview.truncated || []).length > 0 && (
              <p className="text-cz-warning text-xs px-3 py-2">
                {calPreview.truncated.length} pulje(r) fik færre etapeløb end target (katalog-loft) — se konsol/summary for detaljer.
              </p>
            )}
          </div>
        )}

        {calResult && (
          <p className="text-cz-success text-xs">
            ✅ Genereret: {calResult.racesInserted} løb · {calResult.stageProfiles} profiler · {calResult.stageSchedules} etape-tider
          </p>
        )}
      </AdminSection>

      <AdminSection title="Aktive auktioner">
        {activeAuctions.length === 0 ? (
          <p className="text-cz-3 text-xs">Ingen aktive eller forlængede auktioner.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {activeAuctions.map(a => {
              const riderName = `${a.rider?.firstname || ""} ${a.rider?.lastname || ""}`.trim() || "—";
              const sellerName = a.seller?.name || (a.seller_team_id ? "(ukendt sælger)" : "AI");
              const endTxt = a.calculated_end
                ? new Date(a.calculated_end).toLocaleString("da-DK", { timeZoneName: "short" })
                : "—";
              return (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 bg-cz-subtle rounded-cz px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-cz-1 text-sm font-medium">
                      {riderName}
                      {a.is_flash && <span className="ms-2 text-cz-3 text-xs">(flash)</span>}
                      {a.is_guaranteed_sale && <span className="ms-2 text-cz-3 text-xs">(garanteret)</span>}
                    </p>
                    <p className="text-cz-3 text-xs">
                      Sælger: {sellerName} · Pris: {formatCz(a.current_price)} · Bud: {a.unique_bidder_count} · Slutter: {endTxt}
                      {a.status === "extended" && <span className="ms-2 text-cz-warn">forlænget</span>}
                    </p>
                  </div>
                  <button
                    onClick={() => handleCancelAuction(a)}
                    disabled={loading[`cancel_auction_${a.id}`]}
                    className="px-3 py-1.5 bg-cz-danger-bg text-cz-danger border border-cz-danger/30 rounded-cz text-xs hover:brightness-110 disabled:opacity-50 transition-all">
                    {loading[`cancel_auction_${a.id}`] ? "Annullerer..." : "Annullér"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <p className="text-cz-3 text-xs mt-3">Annullering frigiver alle bud (balance er aldrig deduceret) og notificerer budgivere + sælger.</p>
      </AdminSection>

      <AdminSection title="Sæson-transition preview (næste sæson-start)">
        <p className="text-cz-3 text-xs mb-3">
          v3.78: Sponsor, lånerenter og lønninger udbetales nu ved STARTEN af næste sæson (samtidig). Tabellen viser samlet cashflow ved sæsonskiftet i den rækkefølge engine&apos;n kører: balance + sponsor − renter − løn = balance efter start. Nødlån oprettes hvis resultatet er negativt.
        </p>
        <div className="flex gap-3 mb-4 flex-wrap">
          <div className="flex-1">
            <label className="block text-cz-3 text-xs mb-1">Vælg sæson (den sæson der afsluttes)</label>
            <select value={previewSeason} onChange={e => setPreviewSeason(e.target.value)}
              className="w-full bg-cz-subtle border border-cz-border rounded-cz px-3 py-2 text-cz-1 text-sm focus:outline-hidden">
              <option value="">Vælg sæson...</option>
              {seasons.map(s => <option key={s.id} value={s.id}>Sæson {s.number} ({s.status})</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <button onClick={loadSeasonPreview} disabled={loadingPreview || !previewSeason}
              className="px-4 py-2 bg-cz-subtle text-cz-2 border border-cz-border rounded-cz text-sm hover:bg-cz-subtle hover:text-cz-1 disabled:opacity-50">
              {loadingPreview ? "Indlæser..." : "Vis preview"}
            </button>
          </div>
        </div>
        {seasonPreview && (
          <div className="overflow-x-auto rounded-cz border border-cz-border">
            <table data-sortable className="w-full text-xs min-w-[760px]">
              <thead>
                <tr className="border-b border-cz-border">
                  <SortableTh sortKey="team" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-left">Hold</SortableTh>
                  <SortableTh sortKey="balance" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">Balance</SortableTh>
                  <SortableTh sortKey="sponsor" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">+ Sponsor (start)</SortableTh>
                  <SortableTh sortKey="interest" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">− Renter</SortableTh>
                  <SortableTh sortKey="salary" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">− Løn</SortableTh>
                  <SortableTh sortKey="balance_after" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">Balance efter start</SortableTh>
                  <SortableTh sortKey="emergency_loan" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">Nødlån?</SortableTh>
                  <SortableTh sortKey="satisfaction" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">Tilfredshed</SortableTh>
                  <SortableTh sortKey="rank" sort={seasonPreviewSort} sortDir={seasonPreviewSortDir} onSort={handleSeasonPreviewSort}
                    className="px-3 py-2 text-right">Rang</SortableTh>
                </tr>
              </thead>
              <tbody>
                {sortedSeasonPreview.map(row => (
                  <tr key={row.team_id} className={`border-b border-cz-border ${row.needs_emergency_loan ? "bg-cz-danger-bg" : ""}`}>
                    <td className="px-3 py-2">
                      <p className="text-cz-1 font-medium">{row.team_name}</p>
                      <p className="text-cz-3">Div {row.division}</p>
                    </td>
                    <td className="px-3 py-2 text-right text-cz-2 font-mono">{row.current_balance?.toLocaleString("da-DK")}</td>
                    <td className="px-3 py-2 text-right text-cz-accent-t font-mono">+{row.next_season_sponsor?.toLocaleString("da-DK")}</td>
                    <td className="px-3 py-2 text-right text-cz-warning font-mono">
                      {row.loan_interest > 0 ? `-${row.loan_interest?.toLocaleString("da-DK")}` : "—"}
                    </td>
                    <td className="px-3 py-2 text-right text-cz-danger font-mono">-{row.salary_deduction?.toLocaleString("da-DK")}</td>
                    <td className={`px-3 py-2 text-right font-mono font-bold ${row.balance_after < 0 ? "text-cz-danger" : "text-cz-success"}`}>
                      {row.balance_after?.toLocaleString("da-DK")}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {row.needs_emergency_loan
                        ? <span className="text-cz-danger font-mono">+{row.emergency_loan_amount?.toLocaleString("da-DK")}</span>
                        : <span className="text-cz-3">—</span>}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      <span className={row.board_satisfaction >= 70 ? "text-cz-success" : row.board_satisfaction >= 40 ? "text-cz-accent-t" : "text-cz-danger"}>
                        {row.board_satisfaction}%
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right text-cz-2 font-mono">#{row.current_rank || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {seasonPreview && (
          <p className="text-cz-3 text-xs mt-2">
            Preview er ikke bindende. Udfør sæsonskiftet via &quot;Udfør sæsonskifte&quot;-knappen i Sæson-cyklus-sektionen ovenfor.
          </p>
        )}
      </AdminSection>
    </>
  );
}
