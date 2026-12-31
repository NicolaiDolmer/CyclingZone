// #4628 (slice 3 af #4622) — T3-heroens stat-raekke (PAGE_TEMPLATES.md §T3:
// "Stat row: 1px top rule, pt-4; label text-3xs uppercase tracking .1em
// --text-3; value data font 20px/650 tabular").
//
// Opskriften var kopieret lokalt paa tre sider (manager-, hold- og loebssiden)
// som en ren `flex ... overflow-x-auto`. Den kopi klipper: audit 2026-09
// (raekke #37) fandt at /managers/:teamId's fjerde tal ("ACHIEVEMENTS") helt
// forsvandt paa 375px, hvor kun en tom skillelinje stod tilbage i kanten.
// Vandret scroll inde i et hero-kort er hverken synligt eller forventet, og
// TASTE P10 kraever at mobil viser de SAMME tal som desktop.
//
// Loesningen er geometri, ikke faerre tal: 2 kolonner paa mobil (grid), den
// uaendrede vandrette raekke fra sm og op. Tallene er tabulaere begge steder.
//
// Filen er .jsx og ikke .tsx (hard rule 31) af samme grund som Segmented.jsx:
// CI's `npm run typecheck` mangler @types/react. Se PR-beskrivelsen (#4628).
//
// #5008-følgefejl: et femte tal (managerprofilens "Forum posts") gjorde
// 2-kolonners-mobilgitteret ovenfor til TRE rækker i stedet for to. Den
// ekstra rækkes højde var nok til at skubbe T3-tablisten (Tabs.jsx) ned i den
// stribe som Layout.jsx's faste MobileQuickNav-bar (56px, `fixed bottom-0`)
// dækker på mobil — et reelt klik-igennem-tab (bekræftet på mobile-webkit
// 390x664: fanerækken landede delvist under baren allerede ved førstegangs-
// rendering, ikke kun ved scroll), ikke kun et test-artefakt. 3 kolonner fra
// 5 tal og opefter holder rækkeantallet på to, som før #5008 — ingen tal
// skjules (TASTE P10 kræver stadig de samme tal på mobil som desktop).
//
// #7778 udgave E: `flush` udelader rækkens egen top-streg og luft, fordi
// løbshovedet selv tegner hairlines mellem sine rækker. Uden `flush` er alt uændret.
//
// props:
//   items — [{ label, value, sub? }]
//     help — én kort forklaring; navnet får en prikket streg og viser den ved hover, fokus og tryk (#8281)
//   flush — uden mt-5/border-t/pt-4 (default false)
//     quiet — faktum i lille skrift. Er mindst ét felt stille, deles rækken i to grupper uden
//       lodrette streger: de store tal til venstre og de stille til højre; på telefon står de
//       stille i to kolonner under en streg (#8281, ejer 31/12). Uden `quiet` er alt uændret.
import { SENTENCE_CASE, STAT_LABEL_SENTENCE_SIZE } from "./sentenceCase.ts";
import HelpLabel from "./HelpLabel.tsx";

function StatField({ item, className = "" }) {
  return (
    <div className={className}>
      <div className={`${item.quiet ? "" : "mb-1 "}font-data text-3xs font-semibold uppercase tracking-widest text-cz-3 ${SENTENCE_CASE} ${STAT_LABEL_SENTENCE_SIZE} sentence:text-cz-2 ${item.quiet ? "sentence:font-normal" : ""}`.trimEnd()}>
        {item.help ? <HelpLabel label={item.label} help={item.help} /> : item.label}
      </div>
      <div className={item.quiet
        ? "font-data text-sm font-semibold leading-7 tabular-nums text-cz-1 sm:whitespace-nowrap"
        : "font-data text-[20px] font-[650] leading-tight tabular-nums text-cz-1 sm:whitespace-nowrap"}
      >
        {item.value}
      </div>
      {item.sub && (
        <div className="mt-0.5 font-data text-2xs text-cz-3 sm:whitespace-nowrap">{item.sub}</div>
      )}
    </div>
  );
}

export function HeroStats({ items, className = "", flush = false }) {
  const frame = flush ? "" : "mt-5 border-t border-cz-border pt-4 ";
  const quiet = items.filter((item) => item.quiet);
  if (quiet.length > 0) {
    return (
      <div className={`${frame}flex flex-wrap items-start justify-between gap-x-7 gap-y-3 ${className}`.trim()}>
        <div className="flex min-w-0 max-w-full flex-wrap gap-x-6 gap-y-3 sm:gap-x-5 xl:gap-x-7">
          {items.filter((item) => !item.quiet).map((item) => (
            <StatField key={item.label} item={item} className="min-w-0 max-w-full" />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:border-t max-sm:border-cz-border max-sm:pt-3 sm:gap-x-5 xl:gap-x-7">
          {quiet.map((item) => <StatField key={item.label} item={item} className="min-w-0" />)}
        </div>
      </div>
    );
  }
  const gridBase = items.length >= 5
    ? `cz-field-rules ${frame}grid grid-cols-3 gap-x-4 gap-y-4 sm:flex sm:gap-0 sm:overflow-x-auto`
    : `cz-field-rules ${frame}grid grid-cols-2 gap-x-6 gap-y-4 sm:flex sm:gap-0 sm:overflow-x-auto`;
  return (
    <div
      className={`${gridBase} ${className}`.trim()}
    >
      {items.map((item) => (
        <StatField
          key={item.label}
          item={item}
          className="min-w-0 sm:me-6 sm:shrink-0 sm:border-e sm:border-cz-border sm:pe-6 sm:last:me-0 sm:last:border-e-0 sm:last:pe-0"
        />
      ))}
    </div>
  );
}

export default HeroStats;
