// Season Planner — master-canvas (desktop SVG kampagne-bræt, spec §3A / Direction E).
//
// Én lane pr. rytter: venstre skinne (nation, navn, OVR, type, akademi), midten =
// form-kurve over den tids-proportionale sæson-akse (potentiel top stiplet vs
// realiseret fyldt = koblingen synlig, spec §2), build/taper-skygge, payback-hul,
// NOW-markør; højre skinne = peak-tokens + trænings-status-chip. Løb-hoveder +
// rytter-navne er tastatur-fokuserbare (åbner skuffen); peak-brackets kan trækkes
// for at om-målrette (snap til nærmeste løb, respekterer lås) — al mutation er også
// tilgængelig via skuffens knapper (a11y: drag er en mus/touch-forbedring).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { sampleFormCurves } from "../../lib/plannerCurve";
import { statColor, statTextColor } from "../../lib/statColor";
import { RIDER_TYPE_KEYS } from "../../lib/riderTypeKeys";
import { Flag } from "../Flag";
import { StarIcon, FlagIcon, CheckIcon, ArrowDownIcon } from "../ui";
import TerrainTypeGlyph from "../race/TerrainTypeGlyph.jsx";
import { terrainDisplayType } from "../../lib/terrainTypeIcons";
import { bucketProfileType } from "../../lib/racePeek.ts";
import { CZ, dateToOrdinal, monthTicks, statusMeta, riderFullName, railName, formatRaceDateLabel, formatOrdinalShort, placeAxisLabels } from "./plannerShared";
import { isPeakTargetOpen, isYouthPlannerRider } from "./plannerSquadModel";

const VBW = 940, RAIL = 246, RRAIL = 164;
// Status-maerket i hoejre skinne: bredt nok til den laengste tekst paa alle fem sprog.
const CHIP_W = RRAIL - 12;
const MONTH_Y = 10, GLYPH_Y = 15, DATE_ROW_H = 14;
const CX = RAIL, CW = VBW - RAIL - RRAIL;
// #2519: AXIS +12px (fra 36) for at give plads til en dato-label pr. løbshoved
// (item 1 i spec) uden at flytte månedsticks/NOW-markør's relative placering.
// #2849 bølge 6 (ejer-beslutning 25/7): LANE 88 -> 64, TOP/BOT_PAD strammet
// tilsvarende. Brættets formål er overblik over HELE truppen, og med 88 fyldte
// 20 ryttere ~2000px lodret — man scrollede i stedet for at overskue. 64 giver
// ~1400px for samme trup uden at gøre form-kurverne uaflæselige.
// #8419: hovedet har faste raekker, saa intet ligger oven i hinanden: maaneder, terraen, to raekker datoer
// ("I dag" og loebenes datoer deler dem, se placeAxisLabels).
// Navnet i venstre skinne: fra flaget til lidt før ratingen.
const NAME_X = 50, NAME_ROOM = RAIL - 44 - NAME_X - 6, NAME_FONT = "'DM Sans', sans-serif";
const AXIS = 66, LANE = 64, TOP_PAD = 10, BOT_PAD = 12;

export default function MasterCanvas({ riders: allRiders, races, today, leadupDays, filter, selectedRaceId, selectedRiderId, onSelectRace, onSelectRider, onRetarget, onCreatePeak }) {
  const { t } = useTranslation(["planner", "riderTypes", "races"]);
  const svgRef = useRef(null);
  const [measureName, setMeasureName] = useState(() => () => 0);
  useEffect(() => {
    let live = true;
    const readFont = () => {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!live || !ctx) return;
      ctx.font = `500 13.5px ${NAME_FONT}`;
      setMeasureName(() => (text) => ctx.measureText(text).width);
    };
    readFont();
    void document.fonts?.ready.then(readFont);
    return () => { live = false; };
  }, []);
  const [drag, setDrag] = useState(null); // { planId, riderId, previewOrd }
  const months = t("months", { returnObjects: true });

  const nowOrd = dateToOrdinal(today);
  // #5992: brættet planlægger seniortruppen. Ungdomsryttere kører ikke
  // seniorkalenderens løb og hører ikke hjemme i lanerne.
  const riders = useMemo(() => (allRiders || []).filter((rd) => !isYouthPlannerRider(rd)), [allRiders]);

  // Synlige løb (filter mine/alle) + gyldig dato.
  const visRaces = useMemo(() => (races || [])
    .filter((r) => r.date && (filter === "all" || r.isMine))
    .map((r) => ({ ...r, ord: dateToOrdinal(r.date) }))
    .filter((r) => r.ord != null)
    .sort((a, b) => a.ord - b.ord), [races, filter]);

  // Ordinal-interval: alle synlige løb + peaks + i dag, polstret.
  const { startOrd, endOrd } = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    const bump = (o) => { if (o != null) { lo = Math.min(lo, o); hi = Math.max(hi, o); } };
    for (const r of visRaces) bump(r.ord);
    bump(nowOrd);
    for (const rd of riders || []) for (const p of rd.peaks || []) { bump(dateToOrdinal(p.windowStart)); bump(dateToOrdinal(p.windowEnd)); }
    if (!Number.isFinite(lo)) { lo = nowOrd ?? 0; hi = lo + 180; }
    const pad = Math.max(6, Math.round((hi - lo) * 0.04));
    return { startOrd: lo - pad, endOrd: hi + pad };
  }, [visRaces, riders, nowOrd]);

  const clipId = useId();
  const span = Math.max(1, endOrd - startOrd);
  const x = (ord) => CX + ((ord - startOrd) / span) * CW;
  const ordFromClientX = (clientX) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const vbX = ((clientX - rect.left) / rect.width) * VBW;
    return startOrd + ((vbX - CX) / CW) * span;
  };

  const ticks = monthTicks(startOrd, endOrd, months);
  const H = AXIS + (riders?.length || 0) * LANE + 8;

  // ── Drag-håndtering: om-målret et peak til nærmeste egnede løb ──────────────
  // #2455: et FORSLAG har ingen ægte rider_peak_plans-id — at trække det til et
  // andet løb kan derfor ikke PATCHe en eksisterende plan; det OPRETTER i stedet
  // en ægte plan mod løbet manageren droppede den på (= implicit "justér + accept").
  const dragEnd = () => {
    if (!drag) return;
    const rider = riders.find((r) => r.id === drag.riderId);
    const plan = rider?.peaks.find((p) => p.id === drag.planId);
    if (plan && !plan.locked) {
      // Egnede løb: samme filter-synlige løb, ikke rytterens nuværende mål, ikke et
      // løb rytteren allerede topper (duplikat afvises server-side alligevel).
      // #4212: kun ÆGTE peak-mål blokerer — et andet uaccepteret forslag må
      // ALDRIG forhindre en retarget (forslaget har ingen bindende plads endnu).
      const taken = new Set(rider.peaks.filter((p) => !p.isSuggestion).map((p) => p.targetRaceId));
      // #5992: et startet eller kørt løb kan ikke længere være et peak-mål.
      const eligible = visRaces.filter((r) => r.id !== plan.targetRaceId && !taken.has(r.id) && isPeakTargetOpen(r, nowOrd));
      let best = null, bestD = Infinity;
      for (const r of eligible) { const d = Math.abs(r.ord - drag.previewOrd); if (d < bestD) { bestD = d; best = r; } }
      if (best && bestD <= span / 24) {
        if (plan.isSuggestion) onCreatePeak(rider.id, best.id);
        else onRetarget(plan.id, best.id);
      }
    }
    setDrag(null);
  };

  // ── "Planlægger mod"-mål (#2519, issue-krav 2) ──────────────────────────────
  // Mens et peak-token trækkes: forhåndsvis samme "nærmeste egnede løb"-logik som
  // dragEnd (uden at committe) — falder tilbage til peakens NUVÆRENDE mål hvis
  // ingen egnet løb er inden for snap-afstand. Ellers: en valgt rytter-lane med
  // mindst én peak (ægte eller assistent-forslag) viser sit næste kommende mål,
  // så manageren kan se hvad han netop klikkede ind på uden at åbne skuffen.
  let planningTarget = null;
  if (drag) {
    const dragRider = (riders || []).find((r) => r.id === drag.riderId);
    const dragPlan = dragRider?.peaks.find((p) => p.id === drag.planId);
    if (dragPlan) {
      // #4212: samme regel som dragEnd — et forslags mål blokerer ikke.
      const taken = new Set(dragRider.peaks.filter((p) => !p.isSuggestion).map((p) => p.targetRaceId));
      const eligible = visRaces.filter((r) => r.id !== dragPlan.targetRaceId && !taken.has(r.id) && isPeakTargetOpen(r, nowOrd));
      let best = null, bestD = Infinity;
      for (const r of eligible) { const d = Math.abs(r.ord - drag.previewOrd); if (d < bestD) { bestD = d; best = r; } }
      planningTarget = (best && bestD <= span / 24) ? best : (visRaces.find((r) => r.id === dragPlan.targetRaceId) || null);
    }
  } else if (selectedRiderId) {
    const rider = (riders || []).find((r) => r.id === selectedRiderId);
    const ridersPeaks = (rider?.peaks || [])
      .map((p) => ({ ...p, ord: dateToOrdinal(p.windowStart) }))
      .filter((p) => p.ord != null)
      .sort((a, b) => a.ord - b.ord);
    const chosen = ridersPeaks.find((p) => (nowOrd == null ? true : p.ord >= nowOrd)) || ridersPeaks[0];
    if (chosen) planningTarget = visRaces.find((r) => r.id === chosen.targetRaceId) || null;
  }

  // Datoerne over kurverne: "I dag" foerst, saa valgt loeb, saa loeb med en formtop, saa resten. En dato uden
  // plads vises ikke oven i en anden; den staar i loebets tooltip og i listen nedenfor.
  const isTargeted = (raceId) => (riders || []).some((rd) => rd.peaks.some((p) => !p.isSuggestion && p.targetRaceId === raceId));
  const labelWidth = (label) => label.length * 4.8 + 8;
  const placed = placeAxisLabels([
    ...(nowOrd != null ? [{ id: "today", x: x(nowOrd), w: labelWidth(t("today")), priority: 0 }] : []),
    ...visRaces.map((r) => ({
      id: r.id, x: x(r.ord), w: labelWidth(formatRaceDateLabel(r, months)),
      priority: r.id === selectedRaceId ? 1 : isTargeted(r.id) ? 2 : 3,
    })),
  ], { min: CX, max: VBW });
  const labelY = (row) => AXIS - 6 - row * DATE_ROW_H;

  return (
    <div>
      {/* Fast indikator-strip: kun synlig mens et peak-token trækkes/vælges (item 2). */}
      {planningTarget && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-cz-border bg-cz-subtle text-2xs text-cz-1">
          <FlagIcon size={13} className="text-cz-accent-t" aria-hidden="true" />
          <span>{t("planningTowards.label", { race: planningTarget.name, date: formatRaceDateLabel(planningTarget, months) })}</span>
        </div>
      )}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VBW} ${H}`}
        width="100%"
        role="img"
        aria-label={t("page.title")}
        style={{ display: "block", touchAction: drag ? "none" : "auto" }}
        onPointerMove={(e) => { if (drag) setDrag((d) => ({ ...d, previewOrd: ordFromClientX(e.clientX) ?? d.previewOrd })); }}
        onPointerUp={dragEnd}
        onPointerLeave={() => { if (drag) dragEnd(); }}
      >
      <defs><clipPath id={clipId}><rect x={CX} y="0" width={CW} height={H} /></clipPath></defs>
      {/* Måneds-ticks (tids-proportional akse) */}
      {ticks.map((tk, i) => (
        <g key={`m${i}`}>
          <line x1={x(tk.ord)} y1={AXIS} x2={x(tk.ord)} y2={H} stroke={CZ.border} strokeWidth="1" />
          <text x={x(tk.ord) + 3} y={MONTH_Y} fontSize="10" fill={CZ.t3} style={{ fontFamily: "Inter Tight, monospace" }}>{tk.label}</text>
        </g>
      ))}

      {/* Løb-markører: klikbare + tastatur-fokuserbare hit-områder + terræn-glyf */}
      {visRaces.map((r, i) => {
        const rx = x(r.ord);
        // #4212: et forslag er ikke manageren mål endnu — kun ÆGTE peaks tegner
        // løbet som "targeted" (gyldne markør).
        const targeted = isTargeted(r.id);
        const gap = i === 0 || rx - x(visRaces[i - 1].ord) > 34;
        const active = r.id === selectedRaceId;
        // #6683: r.terrainProfile er løbets dominerende profile_type fra samme kalender-model
        // som CalendarPage.jsx (buildCalendarModel, backend/lib/raceCalendar.js); mangler den
        // (ældre svar), tegnes den grove kategori. Samme ikon + navn som resten af appen.
        const terrainType = r.terrainProfile || bucketProfileType(r.terrain);
        const terrainLabel = t(`races:detail.profileType.${terrainDisplayType(terrainType) || "flat"}`);
        return (
          <g key={r.id}>
            <line x1={rx} y1={AXIS} x2={rx} y2={H} stroke={targeted ? CZ.goldDeep : CZ.border} strokeWidth={targeted ? 1.2 : 1} strokeDasharray="1 3" opacity={targeted ? 0.6 : 0.5} />
            {/* #6683: samme farvede streg-ikon som kalenderen og etapesiden
                (TerrainTypeGlyph), indlejret via foreignObject — samme mønster som
                Flag/StarIcon længere nede i dette canvas. Glyffen bærer sin egen
                aria-label (typens navn); hit-området nedenfor bærer stadig den fulde
                navn · dato · terræn-label. */}
            {gap && (
              <foreignObject x={rx - 11} y={GLYPH_Y} width="22" height="18" pointerEvents="none">
                <div
                  xmlns="http://www.w3.org/1999/xhtml"
                  title={terrainLabel}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: "100%", height: "100%", pointerEvents: "auto",
                  }}
                >
                  <TerrainTypeGlyph profileType={terrainType} size={18} />
                </div>
              </foreignObject>
            )}
            {/* #2519 item 1 / #8419: valgt løb og løb med peaks får pladsen først
                (placeAxisLabels); resten vises, hvor der er plads, og ellers i
                hover-tooltippen på hit-området nedenfor. */}
            {placed.has(r.id) && (() => {
              const label = formatRaceDateLabel(r, months);
              const w = labelWidth(label);
              const { x: lx, row } = placed.get(r.id);
              const emphasized = active || targeted;
              return (
                <g pointerEvents="none">
                  {emphasized && (
                    <rect x={lx - w / 2} y={labelY(row) - 9} width={w} height="12" rx="2"
                      fill={CZ.card} stroke={active ? CZ.goldDeep : CZ.border} strokeWidth="0.8" opacity="0.95" />
                  )}
                  <text x={lx} y={labelY(row)} textAnchor="middle" fontSize={10}
                    fill={active ? CZ.goldDeep : emphasized ? CZ.t2 : CZ.t3}
                    fontWeight={active ? 600 : 400}
                    style={{ fontFamily: "Inter Tight, monospace" }}>
                    {label}
                  </text>
                </g>
              );
            })()}
            <rect
              x={rx - 6} y={AXIS} width="12" height={H - AXIS}
              fill={active ? CZ.gold : "transparent"} opacity={active ? 0.12 : 1}
              tabIndex={0} role="button"
              aria-label={`${r.name} · ${formatRaceDateLabel(r, months)} · ${terrainLabel}`}
              style={{ cursor: "pointer" }}
              onClick={() => onSelectRace(r.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectRace(r.id); } }}
            >
              {/* Hover-tooltip: navn + dato for ALLE løb, også hvor statisk label ikke kan være */}
              <title>{`${r.name} · ${formatRaceDateLabel(r, months)}`}</title>
            </rect>
          </g>
        );
      })}

      {/* #2519 item 2a: lodret guide-linje der fremhæver mål-løbets kolonne mens
          et peak-token er valgt (rytter-lane med peak) eller trækkes. Tegnes
          efter løb-markørerne (over de tynde per-løb streger) men under
          NOW-markøren, så begge forbliver læsbare hvis de falder sammen. */}
      {planningTarget && (
        <line x1={x(planningTarget.ord)} y1={AXIS} x2={x(planningTarget.ord)} y2={H} stroke={CZ.goldDeep} strokeWidth="2" opacity="0.45" />
      )}

      {/* NOW-markør */}
      {nowOrd != null && (
        <g>
          <line x1={x(nowOrd)} y1={AXIS} x2={x(nowOrd)} y2={H} stroke={CZ.goldDeep} strokeWidth="1.4" />
          <text x={placed.get("today").x} y={labelY(0)} textAnchor="middle" fontSize="10" fontWeight="600" fill={CZ.goldDeep} style={{ fontFamily: "Inter Tight, monospace" }}>{t("today")}</text>
          <circle cx={x(nowOrd)} cy={AXIS} r="2.5" fill={CZ.goldDeep} />
        </g>
      )}

      {/* Rytter-lanes */}
      {(riders || []).map((rd, idx) => {
        const y0 = AXIS + idx * LANE, top = y0 + TOP_PAD, bot = y0 + LANE - BOT_PAD;
        const baseline = rd.form == null ? 50 : rd.form;
        const yFor = (v) => top + (1 - v / 100) * (bot - top);
        const peaks = (rd.peaks || []).map((p) => ({
          ...p,
          startO: dateToOrdinal(p.windowStart),
          endO: dateToOrdinal(p.windowEnd),
        })).filter((p) => p.startO != null && p.endO != null);
        // #4212 (retning B): et forslag er stadig VIST (bracket, stiplet/ghost —
        // se rendering nedenfor), men tæller ALDRIG som en af de {maxPerRider}
        // rigtige peak-pladser. Kurven, used-tælleren og token-prikkerne
        // afspejler kun kontrakter manageren selv har indgået.
        const realPeaks = peaks.filter((p) => !p.isSuggestion);
        // #5321: ratingen kommer FRA serveren (GET /peak-plans/board), som regner
        // den med den samme opskrift som alle andre flader. Regn den aldrig her:
        // `rd.abilities` er løbsmotorens udsnit af evnerne, og en rating regnet
        // på et udsnit giver et andet tal end Mit hold og rytterprofilen.
        const ovr = rd.rating;
        // #2447: ryttertype-label kommer nu fra samme riderTypes-i18n-namespace som
        // RiderTypeBadge (kanonisk kilde) i stedet for plannerens egen (dengang
        // afvigende) type.*-tekster — se backwards-check i PR-beskrivelsen.
        const typeLabel = rd.primaryType && RIDER_TYPE_KEYS.includes(rd.primaryType)
          ? t(`types.${rd.primaryType}`, { ns: "riderTypes" })
          : (rd.primaryType || "");
        const laneSelected = rd.id === selectedRiderId;

        // Kurve-samples — #4212: kun ÆGTE peaks, et uaccepteret forslag må ikke
        // tegne en form-top manageren ikke har valgt endnu.
        const curve = realPeaks.length
          ? sampleFormCurves({ baseline, peaks: realPeaks.map((p) => ({ windowStartOrd: p.startO, windowEndOrd: p.endO, trainingQuality: p.trainingQuality })), startOrd, endOrd, samples: 90 })
          : null;
        const toPath = (arr) => curve.ordinals.map((o, i) => `${i ? "L" : "M"}${x(o).toFixed(1)} ${yFor(arr[i]).toFixed(1)}`).join(" ");
        const areaPath = curve ? `${toPath(curve.realized)} L${x(curve.ordinals[curve.ordinals.length - 1]).toFixed(1)} ${bot} L${x(curve.ordinals[0]).toFixed(1)} ${bot} Z` : "";

        // #4212: kun ÆGTE peaks tæller/afgør status — et forslag er ikke en
        // kontrakt manageren har indgået, og skal derfor ikke tælle med i "brugt af
        // {max}" eller afgøre on_track/at_risk-chippen.
        const used = realPeaks.length;
        const risky = realPeaks.some((p) => p.status === "at_risk");
        const chip = statusMeta(risky ? "at_risk" : (realPeaks.some((p) => p.status === "on_track") ? "on_track" : "pending"));
        // #2455: mens der findes MINDST ét assistent-forslag i lanen, erstatter
        // forslags-badgen den normale status-chip — ellers opdager manageren
        // aldrig at noget her er et forslag, ikke hans eget valg (issue-krav 3).
        // #4212: badgen skelner nu "kun forslag" fra "ægte peak + forslag" —
        // "1 peak + 1 suggestion", aldrig "2 peaks".
        const suggestionCount = peaks.filter((p) => p.isSuggestion).length;
        const hasSuggestion = suggestionCount > 0;
        const rx0 = VBW - RRAIL + 8;
        // Et langt navn staar paa to linjer; typen rykker ned, saa intet daekker hinanden.
        const { lines: nameLines, size: nameSize } = railName(riderFullName(rd), measureName, NAME_ROOM);
        // Tre linjer staar taettere, saa de og typen stadig er inden for raekken.
        const [nameY, nameStep, typeY] = nameLines.length > 2 ? [14, 13, 53] : nameLines.length > 1 ? [18, 15, 47] : [24, 0, 39];

        return (
          <g key={rd.id}>
            {idx > 0 && <line x1="0" y1={y0} x2={VBW} y2={y0} stroke={CZ.border} strokeWidth="1" />}
            {/* Venstre skinne */}
            <rect x="0" y={y0} width={RAIL} height={LANE} fill={laneSelected ? CZ.subtle : CZ.card} />
            {/* #2447: nationalitet som flag-ikon (Flag-komponenten, kanonisk overalt
                ellers i appen) i stedet for en rå landekode-boks — indlejret via
                foreignObject, da flag-icons-CSS'ens baggrundsbillede-tilgang ikke
                kan udtrykkes som ren SVG. */}
            {rd.nationality && (
              <foreignObject x="8" y={y0 + 14} width="26" height="18">
                <div xmlns="http://www.w3.org/1999/xhtml" style={{ display: "flex", alignItems: "center", height: "100%" }}>
                  <Flag code={rd.nationality} className="text-[15px]" />
                </div>
              </foreignObject>
            )}
            <text
              data-testid="planner-rail-name" x={NAME_X} y={y0 + nameY} fontSize={nameSize} fill={CZ.ink} style={{ fontFamily: NAME_FONT, fontWeight: 500, cursor: "pointer" }}
              tabIndex={0} role="button" aria-label={riderFullName(rd)}
              onClick={() => onSelectRider(rd.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectRider(rd.id); } }}
            >{nameLines.map((line, i) => <tspan key={i} x={NAME_X} dy={i ? nameStep : 0}>{line}</tspan>)}</text>
            <text x="50" y={y0 + typeY} fontSize="10" fill={CZ.t2} style={{ fontFamily: "'DM Sans', sans-serif" }}>{typeLabel}</text>
            {/* #2447: OVR-badge farvet efter samme evne-gradient (statColor/statTextColor,
                SSOT for ALLE rating-visninger) i stedet for en fast ink/gold-kombination
                der blev ulæselig i dark mode (--text-1 er næsten hvid der → gult tal på
                hvid bund). */}
            <rect data-testid="planner-rail-rating" x={RAIL - 44} y={y0 + 15} width="36" height="22" rx="2" fill={statColor(ovr, { scale: "rating" })} />
            <text x={RAIL - 26} y={y0 + 30} textAnchor="middle" fontSize="14" fill={statTextColor(ovr, { scale: "rating" })} style={{ fontFamily: "Inter Tight, monospace", fontWeight: 500 }}>{ovr ?? "—"}</text>
            <text x={RAIL - 26} y={y0 + 45} textAnchor="middle" fontSize="10" fill={CZ.t3} style={{ fontFamily: "Inter Tight, monospace" }}>{t("ovr.label")}</text>

            {/* Baseline */}
            <line x1={CX} y1={yFor(baseline)} x2={x(endOrd)} y2={yFor(baseline)} stroke={CZ.border} strokeWidth="1" strokeDasharray="2 3" />

            {peaks.length === 0 ? (
              <text x={x((startOrd + endOrd) / 2)} y={yFor(baseline) - 6} textAnchor="middle" fontSize="10" fill={CZ.t3} style={{ fontFamily: "'DM Sans', sans-serif" }}>{t("lane.noPeaks")}</text>
            ) : (
              // Intet lag maa gaa ind over navnet eller status, heller ikke mens en formtop traekkes.
              <g clipPath={`url(#${clipId})`} data-testid="planner-lane-layers">
                {/* Build/taper-skygge (optakts-vinduet) */}
                {peaks.map((p) => {
                  // Optakten kan begynde foer kurvens foerste dag; skyggen begynder saa dér, hvor kurven begynder.
                  const from = x(Math.max(startOrd, p.startO - leadupDays));
                  return <rect key={`b${p.id}`} data-testid="planner-leadup" x={from} y={top} width={Math.max(0, x(p.startO) - from)} height={bot - top} fill={CZ.ink} opacity="0.08" />;
                })}
                {/* Realiseret areal + potentiel (stiplet) + realiseret (fyldt streg) —
                    #4212: kun når der findes mindst én ÆGTE peak (curve er null for
                    en rytter med kun et uaccepteret forslag: en flad baseline er den
                    ærlige tilstand, forslaget har ikke sat noget i træningen endnu). */}
                {curve && (
                  <>
                    <path d={areaPath} fill={CZ.ink} opacity="0.15" />
                    <path d={toPath(curve.potential)} fill="none" stroke={CZ.goldDeep} strokeWidth="1.4" strokeDasharray="4 2.5" opacity="0.9" />
                    <path d={toPath(curve.realized)} fill="none" stroke={CZ.ink} strokeWidth="2" />
                  </>
                )}
                {/* Peak-brackets (trækbare hvis ulåst) — #2455: et forslag tegnes
                    stiplet + med hule (ufyldte) håndtag og et ✦-mærke, så det er
                    synligt forskelligt fra en peak manageren selv har sat, indtil
                    han accepterer/justerer den (issue-krav 3). Forslag er ALDRIG
                    låst (de er ikke bindende endnu). */}
                {peaks.map((p) => {
                  const isDragging = drag?.planId === p.id;
                  const shiftO = isDragging && drag.previewOrd != null ? drag.previewOrd - (p.startO + p.endO) / 2 : 0;
                  const bx = x(p.startO + shiftO), bw = Math.max(6, x(p.endO + shiftO) - x(p.startO + shiftO));
                  const midY = (top + bot) / 2;
                  return (
                    <g key={`k${p.id}`} opacity={isDragging ? 0.85 : (p.isSuggestion ? 0.8 : 1)}>
                      {/* #3094: samme forklaring som Trup-fanens badge — en låst
                          bracket uden grund var selve klagen. Hover-titlen giver
                          drag-håndtaget den samme "hvorfor + hvornår" som listen. */}
                      {p.locked && <title>{t("squad.lockedTooltip", { date: formatOrdinalShort(p.startO, months) })}</title>}
                      <rect x={bx} y={top - 3} width={bw} height={bot - top + 6} fill="none" stroke={CZ.goldDeep} strokeWidth="1.3" rx="2" strokeDasharray={p.isSuggestion ? "3 2" : undefined} />
                      {[bx, bx + bw].map((hx, hi) => (
                        <rect
                          key={hi} x={hx - 3} y={midY - 8} width="7" height="16" rx="1.5"
                          fill={p.locked ? CZ.t3 : (p.isSuggestion ? "none" : CZ.gold)} stroke={CZ.goldDeep} strokeWidth={p.isSuggestion ? "1.3" : "0.8"}
                          style={{ cursor: p.locked ? "not-allowed" : "grab", touchAction: "none" }}
                          onPointerDown={(e) => { if (!p.locked) { e.currentTarget.setPointerCapture?.(e.pointerId); setDrag({ planId: p.id, riderId: rd.id, previewOrd: (p.startO + p.endO) / 2 }); } }}
                        />
                      ))}
                      {p.locked && <text x={bx + bw / 2} y={top + 8} textAnchor="middle" fontSize="10" fill={CZ.t2} style={{ fontFamily: "Inter Tight, monospace" }}>{t("status.locked")}</text>}
                      {/* #2849 bølge 6: ✦-emoji erstattet af StarIcon (stroke-ikonsæt,
                          audit-fund F9) — samme stjerne-sti som ui/icons/StarIcon,
                          indlejret via foreignObject (samme mønster som Flag ovenfor). */}
                      {p.isSuggestion && (
                        <foreignObject x={bx + bw / 2 - 6} y={top - 1} width="12" height="12" pointerEvents="none">
                          <div xmlns="http://www.w3.org/1999/xhtml" style={{ display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%", color: CZ.goldDeep }}>
                            <StarIcon size={10} aria-hidden="true" />
                          </div>
                        </foreignObject>
                      )}
                    </g>
                  );
                })}
              </g>
            )}

            {/* Højre skinne: peak-tokens (#4212: udelukkende ÆGTE peaks — et
                forslag optager ALDRIG en af de to pladser her, den samme regel
                som squadSlots) + status-chip. */}
            {[0, 1].map((k) => {
              const filled = k < used;
              return (
                <circle
                  key={k} cx={rx0 + k * 15} cy={y0 + 22} r="5"
                  fill={filled ? CZ.gold : "none"}
                  stroke={filled ? CZ.goldDeep : CZ.t3} strokeWidth="1.4"
                />
              );
            })}
            {peaks.length > 0 && (() => {
              const good = chip.tone === "good" && !hasSuggestion;
              // #4212: "1 peak + 1 suggestion", aldrig "2 peaks", og kun når der reelt
              // findes en ægte peak VED SIDEN AF forslaget.
              const text = hasSuggestion
                ? (used > 0 ? t("assistant.badgeMixed", { real: used, count: suggestionCount }) : t("assistant.badge"))
                : `${chip.glyph ? `${chip.glyph} ` : ""}${t(`status.${chip.key}`)}`;
              return (
                <foreignObject x={rx0} y={y0 + 40} width={CHIP_W} height="18">
                  <div xmlns="http://www.w3.org/1999/xhtml" title={text} style={{
                    display: "flex", width: "fit-content", alignItems: "center", gap: "3px", boxSizing: "border-box", maxWidth: "100%", height: "18px",
                    padding: "0 8px", borderRadius: "9px", whiteSpace: "nowrap", fontFamily: "'DM Sans', sans-serif", fontSize: "10px", lineHeight: 1,
                    border: `1px ${hasSuggestion ? "dashed" : "solid"} ${good ? CZ.gold : CZ.goldDeep}`,
                    background: good ? CZ.gold : "transparent", color: good ? "var(--on-accent)" : CZ.goldDeep,
                  }}>
                    {hasSuggestion ? <StarIcon size={10} className="shrink-0" aria-hidden="true" />
                      : chip.icon === "check" ? <CheckIcon size={10} className="shrink-0" aria-hidden="true" />
                        : chip.icon ? <ArrowDownIcon size={10} className="shrink-0" aria-hidden="true" /> : null}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", lineHeight: "16px" }}>{text}</span>
                  </div>
                </foreignObject>
              );
            })()}
          </g>
        );
      })}
      </svg>
    </div>
  );
}
