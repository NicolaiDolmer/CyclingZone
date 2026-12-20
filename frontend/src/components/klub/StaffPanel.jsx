import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { Modal, Button, SkeletonLines } from "../ui";
import { SENTENCE_CASE } from "../ui/sentenceCase.ts";
import { formatNumber } from "../../lib/intl";
import { formatCz } from "../../lib/marketValues.js";
import { statColor } from "../../lib/statColor.js";
import ConfirmModal, { DIALOG_TITLE_CLASS } from "./ConfirmModal";
import { isPreviousDateSettlingError } from "../../lib/previousDateSettling.ts"; // #9435

// Staff-panel (modal) for ét spor: nuværende staff (op til facility.staffSlotsMax,
// #3489) + kandidat-liste (Hire). Loader kandidater via loadCandidates(role) on open.
// Fejl mappes til klub-namespace-nøgler med failed som defaultValue-fallback.
//
// #3489/#3658: kandidaterne vises nu ALTID, uanset om rollen har aktiv(e) staff —
// spilleren skal ikke længere fyre for at SE alternativerne (Discord-feedback
// 12/8). Hire-knappen er kun deaktiveret når ALLE slots er besat (staffSlotsUsed
// >= staffSlotsMax); ellers lander en ny ansættelse i den frie slot.
export default function StaffPanel({ open, track, facility, onClose, loadCandidates, onHire, onFire }) {
  const { t } = useTranslation("klub");
  const { t: tStaff } = useTranslation("staff");
  const [candidates, setCandidates] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [firingStaff, setFiringStaff] = useState(null); // { id, name, salary } | null
  const staffList = facility?.staffList ?? [];
  const slotsMax = facility?.staffSlotsMax ?? 2;
  const slotsFull = staffList.length >= slotsMax;

  useEffect(() => {
    if (!open || !track) return;
    let alive = true;
    setLoading(true); setError(null);
    loadCandidates(track).then((r) => {
      if (!alive) return;
      if (r.ok) setCandidates(r.candidates);
      else setError(t(`errors.${r.error}`, { defaultValue: t("errors.failed") }));
      setLoading(false);
    });
    return () => { alive = false; };
  }, [open, track, loadCandidates, t]);

  const doHire = async (name) => {
    setBusy(true); setError(null);
    const r = await onHire(track, name);
    if (!r.ok) {
      // #9435 "Én besked øverst": striben øverst siger det, så ingen egen besked her.
      if (!isPreviousDateSettlingError(r)) setError(t(`errors.${r.error}`, { defaultValue: t("errors.failed") }));
      setBusy(false);
      return;
    }
    // #3489 kandidatflow-stramning: onHire's facility-refresh opdaterer kun
    // staffList/slots (useFacilities.refresh) — candidates er panel-lokal state,
    // så uden dette genindlæs ville den lige ansatte kandidat blive stående i
    // listen (uden en fungerende Hire-knap) indtil panelet lukkes og genåbnes.
    // Backend udelukker nu aktive navne fra puljen OG fylder den automatisk op
    // igen, så denne genindlæsning både fjerner den ansatte OG viser erstatningen.
    const refreshed = await loadCandidates(track);
    if (refreshed.ok) setCandidates(refreshed.candidates);
    setBusy(false);
  };
  const doFire = async () => {
    if (!firingStaff) return;
    setBusy(true); setError(null);
    const r = await onFire(track, firingStaff.id);
    if (!r.ok && !isPreviousDateSettlingError(r)) setError(t(`errors.${r.error}`, { defaultValue: t("errors.failed") }));
    setBusy(false);
    setFiringStaff(null);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      // TASTE P4 (#3854): sentence case i Inter Tight, ingen Bebas på dialog-titler.
      title={track ? t(`staff.dialogTitle.${track}`, { defaultValue: `${t("sections.staff")} · ${t(`tracks.${track}.name`)}` }) : t("sections.staff")}
      titleClassName={DIALOG_TITLE_CLASS}
    >
      <p className="text-2xs text-cz-3 mb-3">{t("staff.billNote")} · {t("staff.tierGate")}</p>
      {/* #3854 (#9119 fund 2): kravet om rating 80+ for en ekstra opgave skal stå,
          hvor spejderen ansættes, ikke kun i Scouting-centralen. */}
      {track === "scouting" && (
        <p className="text-2xs text-cz-2 mb-3">
          {t(facility?.scoutPerStaff ? "staff.scoutCapacityPerStaff" : "staff.scoutCapacityBest")}
        </p>
      )}
      {error && <p className="text-xs text-cz-danger mb-3" role="alert">{error}</p>}

      {/* #9447: rækkerne skilles af hairlines (PAGE_TEMPLATES T1: row lists),
          ikke af kasser i dialogen (TASTE P3: ingen kasser i kasser) og uden
          guld-kant (TASTE P3: guld står kun fire steder). */}
      {staffList.length > 0 && (
        <div className="mb-3">
          {staffList.map((staff) => (
            <div key={staff.id} className="border-t border-cz-border py-[13px] flex justify-between items-center gap-3">
              <div>
                <div className="text-sm font-medium"><Link to={`/staff/${staff.id}`} onClick={onClose} className="text-cz-1 hover:text-cz-accent-t underline underline-offset-2">{staff.name}</Link> <span className="text-2xs text-cz-2 font-normal">· {track ? t(`roles.${track}`) : ""} · T{staff.tier}</span></div>
                <div className="text-2xs text-cz-2 mt-[3px]">{t("staff.hired")} · {t("staff.salary", { amount: formatNumber(staff.salary) })}</div>
              </div>
              <div className="text-right">
                <Button variant="secondary" size="sm" loading={busy} onClick={() => setFiringStaff(staff)}>{t("staff.release")}</Button>
                <div className="text-3xs text-cz-2 mt-[5px]">{t("staff.severance", { amount: formatNumber(Math.round(staff.salary * 0.5)) })}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className={`text-3xs uppercase tracking-[1.4px] text-cz-2 mb-2 ${SENTENCE_CASE}`}>{t("staff.candidates")}</div>
      {slotsFull && <p className="text-2xs text-cz-3 mb-2">{t("staff.slotsFull")}</p>}
      {loading ? (
        <SkeletonLines lines={3} />
      ) : (
        <div>
          {candidates.map((c) => (
            <div key={c.name} className="border-t border-cz-border py-[13px] flex justify-between items-center gap-3">
              <div className="text-[13px] min-w-0">
                <span className="truncate">{c.name}</span>
                <span className="text-2xs text-cz-2"> · {t("staff.candidate", { tier: c.tier, amount: formatNumber(c.salary) })}{c.topSpecialization && <> · {tStaff(`axes.${c.topSpecialization}`)}</>}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {/* #2890: staffRating, ikke rating — staff-overall (tier-bånd 28-90) er en
                    anden fordeling end rytter-overallRating (median 48 vs. 21). */}
                <span className="font-data tabular-nums font-bold text-sm" style={{ color: statColor(c.overall, { scale: "staffRating" }) }}>{c.overall}</span>
                <Button variant="secondary" size="sm" loading={busy} disabled={slotsFull} onClick={() => doHire(c.name)}>{t("staff.hire")}</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {firingStaff && (
        <ConfirmModal
          open={!!firingStaff}
          title={t("confirm.fireTitle", { name: firingStaff.name })}
          lines={[
            { label: t("confirm.cost"), value: formatCz(Math.round(firingStaff.salary * 0.5)) },
          ]}
          note={t("confirm.severanceNote")}
          confirmLabel={t("staff.release")}
          busy={busy}
          onConfirm={doFire}
          onClose={() => setFiringStaff(null)}
        />
      )}
    </Modal>
  );
}
