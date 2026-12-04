import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { formatNumber } from "../../lib/intl";
import { Section, SectionHeader, ProgressMeter, ChevronRightIcon } from "../../components/ui";
import { appendDate, formatWeekdayShortDate } from "./boardroomFormat.js";

// #4557 · Boardroom · Tillidskort (Main.dc.html §1). Stort tabular-nums-tal +
// (#6935: ugedelta fjernet), 4 kategorimetre (gold fyld, amber under ~60 pr. mockup) og en
// konsekvens-forklaringslinje under hairline. Ingen egen loading/error —
// BoardroomPage swapper hele kort-kroppen ét niveau op (canonical states).
// #4557 (overblik + faner) · `lastMovement` er referatets NYESTE raekke
// (payloadens `minutes[0]`) — mockup 6/9's "Last movement: ... Sun 30 Aug." i
// kortets venstre fod. Mangler den (nyt hold, ingen kvitteringer endnu),
// udelades linjen HELT; en tom "Last movement:"-etiket ville vaere chrome uden
// data (TASTE P11), praecis som GoalReceipt allerede goer det pr. maal.
// #7928 (ejer 4/12, W1) · Tillid er penge: bestyrelsens tillæg på sponsorens
// garanti står i kortets højre fod med kroner på, i stedet for "Ingen aktive
// konsekvenser". Procenten er den nuværende (passiveModifier), kronerne er det
// faktisk udbetalte i sæsonen (sponsorEffect). Trappen er den eksisterende
// (80/60/40/20, boardTransparency.js); ingen ny regel.
function SponsorEffectLine({ passiveModifier, sponsorEffect, t }) {
  const pct = passiveModifier?.pct ?? sponsorEffect?.pct ?? null;
  if (pct == null || pct === 0) return null;
  const tone = pct > 0 ? "text-cz-success" : "text-cz-danger";
  const band = passiveModifier?.band ?? null;
  const amount = Number(sponsorEffect?.bonus);
  const hasAmount = Number.isFinite(amount) && amount !== 0 && sponsorEffect?.seasonNumber != null;
  const signed = `${amount > 0 ? "+" : "-"}${formatNumber(Math.abs(amount))} CZ$`;
  return (
    <div className="min-w-0 lg:text-end">
      <p className={`font-medium ${tone}`}>
        {t(pct > 0 ? "boardroom.confidence.sponsorEffect.bonus" : "boardroom.confidence.sponsorEffect.cut", { pct: Math.abs(pct) })}
      </p>
      <p className="mt-0.5 text-xs text-cz-3">
        {hasAmount && (
          <>{t("boardroom.confidence.sponsorEffect.amount", { amount: signed, season: sponsorEffect.seasonNumber })}{" "}</>
        )}
        {band && <>{t(`boardroom.confidence.sponsorEffect.ladder.${band}`)}{" "}</>}
        <Link to="/sponsors?tab=deal" className="whitespace-nowrap text-cz-accent-t hover:underline">
          {t("boardroom.confidence.sponsorEffect.link")}
        <ChevronRightIcon size={12} aria-hidden="true" className="ms-0.5 inline-block align-[-1px]" />
        </Link>
      </p>
    </div>
  );
}

/** @param {{ confidence: any, lastMovement?: any, passiveModifier?: any, sponsorEffect?: any }} props */
export default function ConfidenceCard({ confidence, lastMovement = null, passiveModifier = null, sponsorEffect = null }) {
  const { t } = useTranslation("board");
  const { value, updatedAt, categories = [], consequence } = confidence;

  return (
    <Section>
      <SectionHeader
        title={t("boardroom.confidence.cardTitle")}
        meta={t("boardroom.confidence.updated", { date: formatWeekdayShortDate(updatedAt) })}
      />
      {/* #5472 · Rækkefølgen tal | fire metre kræver kortets fulde T1-bredde.
          sm: er en VIEWPORT-grænse, og med sidebaren (fra md) har indholdet
          under 520 px ved 774-1023 px vinduer: metrene blev ~70 px, og
          "RESULTATER" løb ud af sin kolonne. Under lg står tallet over metrene. */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center">
        <div className="flex items-baseline gap-2.5">
          <span className="font-data text-[44px] font-bold leading-none tabular-nums text-cz-1">{value}</span>
        </div>
        <div className="grid flex-1 grid-cols-2 gap-3.5 sm:grid-cols-4">
          {categories.map((cat) => {
            const tone = cat.score < 60 ? "warning" : "accent";
            return (
              <div key={cat.key}>
                <p className="mb-1.5 text-3xs font-semibold uppercase tracking-widest text-cz-3">
                  {t(`boardroom.confidence.categories.${cat.key}`, { defaultValue: cat.key })}
                </p>
                <ProgressMeter value={cat.score} tone={tone} ariaLabel={t(`boardroom.confidence.categories.${cat.key}`, { defaultValue: cat.key })} />
                <p className="mt-1 font-data text-xs font-semibold tabular-nums text-cz-1">{cat.score}</p>
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-1.5 border-t border-cz-border pt-3 text-[13px] text-cz-2 lg:flex-row lg:items-baseline lg:justify-between lg:gap-4">
        {lastMovement?.textKey ? (
          <p className="min-w-0">
            <span className="font-medium text-cz-1">{t("boardroom.mandate.receipt.lastMovementPrefix")}</span>{" "}
            {/* #5633 · Linjen er en replik fra et bestyrelsesmedlem, ikke en
                beskrivelse af bevaegelsen. Uden anfoerselstegn og navn laeste den
                som en robot-fortaeller ("Seneste bevaegelse: Vi holder kursen."). */}
            {appendDate(
              lastMovement.memberName
                ? `“${t(lastMovement.textKey, lastMovement.textParams || {})}” ${lastMovement.memberName}`
                : t(lastMovement.textKey, lastMovement.textParams || {}),
              lastMovement.occurredAt ? formatWeekdayShortDate(lastMovement.occurredAt) : "",
            )}
          </p>
        ) : <span />}
        {(() => {
          const effect = <SponsorEffectLine passiveModifier={passiveModifier} sponsorEffect={sponsorEffect} t={t} />;
          const hasEffect = (passiveModifier?.pct ?? sponsorEffect?.pct ?? 0) !== 0;
          if (consequence?.active) {
            return (
              <div className="min-w-0 lg:text-end">
                <p>{t(consequence.lineKey, consequence.lineParams || {})}</p>
                {hasEffect && <div className="mt-1.5">{effect}</div>}
              </div>
            );
          }
          return hasEffect ? effect : (
            <p className="min-w-0 lg:text-end">{t("boardroom.confidence.noConsequenceDefault")}</p>
          );
        })()}
      </div>
    </Section>
  );
}
