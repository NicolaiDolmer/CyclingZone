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
//   items — [{ label, value, sub?, className? }] (className: feltets plads i gitteret)
//     help — én kort forklaring; navnet får en prikket streg og viser den ved hover, fokus og tryk (#8281)
//   flush — uden mt-5/border-t/pt-4 (default false)
//   dense — mindre luft mellem felterne fra sm, så syv tal kan stå på én række (#8281)
import { SENTENCE_CASE, STAT_LABEL_SENTENCE_SIZE } from "./sentenceCase.ts";
import Tooltip from "./Tooltip.jsx";

// Trykfladen går ud over navnet (before), så den kan rammes på telefon uden at flytte rækken.
function HelpLabel({ label = "", help = "" }) {
  return (
    <Tooltip label={help} dismissOnEscape id={undefined}>
      <button
        type="button"
        // Safari fokuserer ikke en knap ved tryk, og fokus er det, der åbner tooltippen.
        onClick={(event) => event.currentTarget.focus()}
        className="relative cursor-help rounded-cz text-start [font:inherit] [letter-spacing:inherit] [text-transform:inherit] underline decoration-cz-3 decoration-dotted underline-offset-4 before:absolute before:-inset-x-2 before:-top-3 before:-bottom-4 before:content-[''] focus-visible:outline-2 focus-visible:outline-cz-accent"
      >
        {label}
      </button>
    </Tooltip>
  );
}

export function HeroStats({ items, className = "", flush = false, dense = false }) {
  const frame = flush ? "" : "mt-5 border-t border-cz-border pt-4 ";
  const gridBase = items.length >= 5
    ? `cz-field-rules ${frame}grid grid-cols-3 gap-x-4 gap-y-4 sm:flex sm:gap-0 sm:overflow-x-auto`
    : `cz-field-rules ${frame}grid grid-cols-2 gap-x-6 gap-y-4 sm:flex sm:gap-0 sm:overflow-x-auto`;
  return (
    <div
      className={`${gridBase} ${className}`.trim()}
    >
      {items.map((item) => (
        <div
          key={item.label}
          className={`min-w-0 ${dense ? "sm:me-3.5 sm:pe-3.5" : "sm:me-6 sm:pe-6"} sm:shrink-0 sm:border-e sm:border-cz-border sm:last:me-0 sm:last:border-e-0 sm:last:pe-0 ${item.className ?? ""}`.trimEnd()}
        >
          <div className={`mb-1 font-data text-3xs font-semibold uppercase tracking-widest text-cz-3 ${SENTENCE_CASE} ${STAT_LABEL_SENTENCE_SIZE} sentence:text-cz-2`}>
            {item.help ? <HelpLabel label={item.label} help={item.help} /> : item.label}
          </div>
          <div className="font-data text-[20px] font-[650] leading-tight tabular-nums text-cz-1 sm:whitespace-nowrap">
            {item.value}
          </div>
          {item.sub && (
            <div className="mt-0.5 font-data text-2xs text-cz-3 sm:whitespace-nowrap">{item.sub}</div>
          )}
        </div>
      ))}
    </div>
  );
}

export default HeroStats;
