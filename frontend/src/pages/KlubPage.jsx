import { useState } from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { EmptyState, ErrorState, PageLoader, PageHeader, Button, Tabs, TabList, Tab, ChevronRightIcon } from "../components/ui";
import StaffOverviewPage from "./StaffOverviewPage.jsx";
import I18nReadyGate from "../components/I18nReadyGate.jsx"; // #3697
import { formatNumber } from "../lib/intl";
import { useFacilities } from "../lib/useFacilities";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import { TRACK_ORDER } from "../lib/facilityDisplay";
import { primaryUpgradeTrack } from "../lib/klubFacilityModel.ts";
import FacilityTrackCard from "../components/klub/FacilityTrackCard.tsx";
import StaffPanel from "../components/klub/StaffPanel";
import ConfirmModal from "../components/klub/ConfirmModal";

// Klub-fladen (#1441 A3): orkestrerer useFacilities-hooken + sub-komponenterne.
// Gater på API'ets `enabled` (403 facilities_disabled → tom-state) så nav + side
// deler samme flag-kilde. Faciliteterne vises i fast TRACK_ORDER; staff redigeres
// i en modal (StaffPanel). Data-drevet: siden viser blot hvad API returnerer.
//
// #2849 bølge 6: migreret til T1 (max-w-4xl, ingen egen side-padding — Layout
// leverer den globale gutter). #8069 T08 (ejer 16/11): det editoriale Bebas-
// sidehoved er afløst af den kanoniske PageHeader (P4); facilitets-listen
// er nu en kanonisk Section+SectionHeader, og en manglende load-fejltilstand
// (facs.error) er lukket med ErrorState + retry.
// #3104 etape C: gyldige faner — Klub (faciliteter, default) · Personale
// (StaffOverviewPage, før egen rute /staff der nu redirecter hertil).
// #6666 retning D (ejer-valgt 16/10): Faciliteter-fanen er nu en kort
// opsummering (drift/løn/saldo) + kort i 3 kolonner med hele niveau-trappen i
// hvert kort; Section-listen, introteksten og sæson-sætningen er erstattet.
const VALID_TABS = ["club", "staff"];

export default function KlubPage() {
  const { t } = useTranslation("klub");
  const facs = useFacilities();
  const [staffTrack, setStaffTrack] = useState(null);
  const [busyTrack, setBusyTrack] = useState(null);
  const [pendingUpgrade, setPendingUpgrade] = useState(null);
  const [upgradeError, setUpgradeError] = useState(null);

  // URL'en ER fane-tilstanden (#3102 etape 2-læringen) — deep-linkbar
  // /klub?tab=staff, og tilbage/frem flytter fanen med.
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab = VALID_TABS.includes(tabParam) ? tabParam : "club";

  function changeTab(next) {
    setSearchParams(prev => {
      const params = new URLSearchParams(prev);
      if (next === "club") params.delete("tab");
      else params.set("tab", next);
      return params;
    }, { replace: true });
  }

  if (facs.loading) return <PageLoader />;

  if (facs.error) {
    return (
      <div className="max-w-4xl mx-auto">
        <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />
        <ErrorState
          title={t("error.load.title", { defaultValue: "Couldn't load the club" })}
          description={t("error.load.description", { defaultValue: "Nothing was lost — your facilities and staff are safe. Try again." })}
          action={
            <Button size="sm" variant="secondary" onClick={facs.refresh}>
              {t("error.load.retry", { defaultValue: "Try again" })}
            </Button>
          }
        />
      </div>
    );
  }

  if (!facs.enabled) return <EmptyState title={t("empty.title")} description={t("empty.description")} />;

  const byTrack = Object.fromEntries(facs.facilities.map((f) => [f.track, f]));
  const ordered = TRACK_ORDER.map((tr) => byTrack[tr]).filter(Boolean);
  // Live faciliteter først (købbare), derefter "Coming soon"-teasers; TRACK_ORDER
  // bevares inden for hver gruppe (#1441 Slice 1).
  const liveFacilities = ordered.filter((f) => f.effectLive);
  const soonFacilities = ordered.filter((f) => !f.effectLive);
  const groupedFacilities = [...liveFacilities, ...soonFacilities];
  const primaryTrack = primaryUpgradeTrack(groupedFacilities);
  // #9119 fund 5: /klub?staff=scouting (fx "Hire a scout" fra scouting-centralen)
  // åbner ansættelsesdialogen direkte, men kun når faciliteten er bygget. Ellers
  // lander spilleren blot på kortet, hvor bygge-knappen står.
  const staffParam = searchParams.get("staff");
  const openStaffTrack = staffTrack
    ?? (staffParam && byTrack[staffParam]?.effectLive && byTrack[staffParam]?.tier > 0 ? staffParam : null);
  const staffFacility = openStaffTrack ? byTrack[openStaffTrack] : null;
  const closeStaffPanel = () => {
    setStaffTrack(null);
    if (staffParam) {
      setSearchParams(prev => {
        const params = new URLSearchParams(prev);
        params.delete("staff");
        return params;
      }, { replace: true });
    }
  };
  const pendingFacility = pendingUpgrade ? byTrack[pendingUpgrade] : null;
  // #6936: backend sender upkeepCharged=false når facilitets-upkeep er fjernet
  // (economy_no_upkeep_v1). Mangler feltet (ældre backend), vises drift som før.
  const showUpkeep = facs.seasonCost?.upkeepCharged !== false;

  // Køb/opgradering binder gold nu → åbn bekræftelses-dialog i stedet for at
  // købe direkte fra kortet (ejer-feedback #1441 A3).
  // #2718-sweep (tavs fejl): resultatet blev kastet væk og dialogen lukkede
  // uanset udfald. Et afvist køb (for lidt gold, backend nede) så derfor præcis
  // ud som et gennemført køb — bortset fra at intet ændrede sig. Nu bliver
  // dialogen stående med årsagen, og fejlen tælles i Sentry.
  const confirmUpgrade = async () => {
    const track = pendingUpgrade;
    setBusyTrack(track);
    setUpgradeError(null);
    const res = await facs.upgrade(track);
    setBusyTrack(null);
    if (res && res.ok === false) {
      // Faste nøgler, ikke backendens rå `error`-streng: den er dansk legacy-tekst
      // og ville lække DA til EN-spillere (samme regel som resolveApiError, #678).
      setUpgradeError(
        res.error === "network" ? t("error.upgrade.network")
          : res.error === "auth" ? t("error.upgrade.auth")
            // #6261: penge låst i auktionsbud.
            : res.error === "insufficient_available_balance" ? t("errors.insufficient_available_balance")
              : t("error.upgrade.failed"),
      );
      reportActionFailure("club_facility_upgrade", { reason: res.error, context: { track } });
      return;
    }
    setPendingUpgrade(null);
  };

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

      {/* #3104 etape C: Personale (~400 sessions/30 dage) ind som fane frem for
          eget nav-punkt — Klubhus-gruppen gik fra 10 til 9 punkter. */}
      <Tabs value={tab} onChange={changeTab} className="mb-4">
        <TabList label={t("page.title")}>
          <Tab value="club">{t("tabs.club")}</Tab>
          <Tab value="staff">{t("tabs.staff")}</Tab>
        </TabList>
      </Tabs>

      {tab === "staff" ? (
        <I18nReadyGate ns="staffOverview"><StaffOverviewPage /></I18nReadyGate>
      ) : (
        <>
          {/* #6666 retning D: kort opsummering øverst (drift, løn, saldo) i stedet
              for introtekst + sæson-sætning i bunden. */}
          {facs.seasonCost && (
            <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1 mb-4">
              {[
                // #6936: ingen drift-linje når facilitets-upkeep ikke trækkes.
                ...(showUpkeep ? [["summary.upkeep", facs.seasonCost.totalUpkeep]] : []),
                ["summary.wages", facs.seasonCost.totalPayroll],
                ["summary.balance", facs.seasonCost.balance],
              ].map(([key, value]) => (
                <div key={key} className="flex items-baseline gap-[6px]">
                  <dt className="text-xs text-cz-2">{t(key)}</dt>
                  <dd className="font-data text-[17px] font-semibold tabular-nums text-cz-1">{formatNumber(value)}</dd>
                </div>
              ))}
            </dl>
          )}

          {/* Kort i 3 kolonner (1 på telefon). Live faciliteter først, så "kommer
              snart" i deres egne rækker, så et lavt teaser-kort aldrig strækkes
              op til et live-korts højde. Kun ét kort får den gyldne knap: den
              billigste mulige opgradering (TASTE: ét guld pr. view). */}
          {[liveFacilities, soonFacilities].map((group, i) => group.length > 0 && (
            <div key={i} className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-[14px] mb-[14px]">
              {group.map((f) => (
                <FacilityTrackCard
                  key={f.track}
                  facility={f}
                  primary={f.track === primaryTrack}
                  busy={busyTrack === f.track}
                  onUpgrade={setPendingUpgrade}
                  onOpenStaff={setStaffTrack}
                  showUpkeep={showUpkeep}
                />
              ))}
            </div>
          ))}
        </>
      )}

      <StaffPanel
        open={!!openStaffTrack}
        track={openStaffTrack}
        facility={staffFacility}
        onClose={closeStaffPanel}
        loadCandidates={facs.loadCandidates}
        onHire={facs.hire}
        onFire={facs.fire}
      />

      <ConfirmModal
        open={!!pendingUpgrade}
        title={t(pendingFacility?.tier === 0 ? "confirm.buildTitle" : "confirm.upgradeTitle")}
        lines={
          pendingFacility
            ? [
                { label: t("confirm.newTier"), value: <>T{pendingFacility.tier} <ChevronRightIcon size={11} aria-hidden="true" className="inline mx-0.5" /> T{pendingFacility.tier + 1}</> },
                { label: t("confirm.cost"), value: formatNumber(pendingFacility.upgradePrice) },
              ]
            : []
        }
        note={t("confirm.deductNote")}
        confirmLabel={t("confirm.confirm")}
        busy={busyTrack === pendingUpgrade}
        error={upgradeError}
        onConfirm={confirmUpgrade}
        onClose={() => { setPendingUpgrade(null); setUpgradeError(null); }}
      />
    </div>
  );
}
