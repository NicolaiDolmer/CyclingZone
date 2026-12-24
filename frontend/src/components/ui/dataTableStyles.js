import { SENTENCE_CASE } from "./sentenceCase.ts";

// #2849 bølge 0 — cz-table-recipen (T2 wide data, docs/design/PAGE_TEMPLATES.md).
// Sticky første kolonne = opak cellebaggrund + 1px højre-rule; erstatter den rå
// `shadow-[10px_0_16px_-16px_…]`-skygge der var copy-pastet i 8+ filer.

// #5471/#4982: `overflow-clip` (hvor browseren kender det) i stedet for
// `overflow-hidden`. Begge klipper cellebaggrunde til de runde hjoerner, men
// `hidden` goer ogsaa kortet til en scroll-container, og saa haenger en sticky
// overskrift fast ved KORTETS top i stedet for ved skaermens. `clip` klipper
// uden at vaere en scroll-container, saa overskriften kan foelge SIDEN. Aeldre
// browsere (iOS < 16) faar `hidden` som foer: runde hjoerner, ingen sticky.
export const WRAP =
  "overflow-hidden supports-[overflow:clip]:overflow-clip rounded-cz border border-cz-border bg-cz-card";
// #4747: headeren skal laases i toppen ved lodret scroll. `overflow-x-auto`
// alene braekker `position: sticky` for theaden — CSS'ens overflow-x/-y-par
// tvinger overflow-y til ogsaa at blive en scroll-container (CSS2.1 §11.1.1),
// og saa laenge DEN container aldrig faktisk scroller internt (ubegraenset
// hoejde), regner den sticky-forankring i forhold til SIN EGEN boks i stedet
// for viewportet — theaden "haenger fast" ved boksens top og scroller vaek
// sammen med resten af siden (verificeret empirisk, ikke kun teori). Auktioner
// og Transferliste omgaar det allerede ved at give scrolleren en reel
// begraenset hoejde (egen scrollbar, samme mønster her): `--table-sticky-offset`
// er den CSS-variabel opgaven bad om i stedet for et hardcodet tal pr. side —
// den rummer AL chrome over selve tabel-kortet (sidehoved + evt. filterbar);
// index.css's default er et generelt skoen (samme størrelsesorden som
// AuctionsPage/TransfersPage's egne 220-260px), sider med usaedvanligt meget
// chrome over tabellen kan overstyre variablen lokalt.
//
// #4982/#5471 (ejer 21/9: "hele siden kan betjenes paa standard-maaden"): den
// lodrette boks findes KUN paa skaerme der er bredere end mobilgraensen (641px+)
// OG mindst 600px hoeje — dvs. desktop og tablet, hvor boksen viser 6+ raekker.
// Paa en telefon i landscape (fx 844 x 390) efterlod `100dvh - 240px` plads til
// ca. to raekker, og spilleren skulle scrolle i en lille boks i stedet for paa
// siden. Under graensen er scrolleren kun VANDRET (`overflow-x-auto`): siden
// scroller som normalt, og brede tabeller kan stadig skubbes til siden. Prisen
// er #4747-noten ovenfor: en vandret scroll-container er ogsaa en lodret, saa
// overskriften foelger ikke siden i DEN tilstand — kun i mobil-standarden, hvor
// der ingen vandret scroll er (MOBILE_SCROLLER nedenfor). Klassenavnene staar
// ordret (ingen skabelon-streng), ellers finder Tailwinds scanner dem ikke.
export const SCROLLER =
  "overflow-x-auto [@media(min-width:641px)_and_(min-height:600px)]:overflow-y-auto [@media(min-width:641px)_and_(min-height:600px)]:max-h-[calc(100dvh-var(--table-sticky-offset))]";
// #5102 (D-047): mobil-standardtilstanden. "Ingen vandret scroll" er en REGEL,
// ikke et haab om at indholdet nok passer — derfor klippes vandret overloeb her,
// og navnecellen wrapper (DataTable's renderStickyCell(..., wrap)). Sammen kan
// et langt rytternavn eller et 8-cifret beloeb ikke laengere snige den vandrette
// scroller tilbage ad bagvejen paa 375px.
// #4982/#5471: INGEN lodret boks laengere — siden scroller. `overflow-x-clip`
// (ikke `hidden`) er det der goer det muligt: `clip` er ikke en scroll-
// container, saa den sticky overskrift foelger SIDEN og bliver staaende i
// toppen af skaermen mens man scroller. `overflow-x-hidden` er fallback for
// browsere uden `clip` (iOS < 16): siden scroller stadig, overskriften foelger
// bare ikke med.
export const MOBILE_SCROLLER = "overflow-x-hidden supports-[overflow:clip]:overflow-x-clip";
// #9329 (TASTE P25, ejer 9/12: B) — rammen i TanstackDataTable.
// FRAME_PAGE: siden ruller som én flade. `overflow: auto clip` er en single-axis
// scroll container (Chrome/Edge 156+): tabellen ruller kun vandret, og den
// lodrette akse er IKKE en scroll-container, så overskriften følger siden (jf.
// #4747-noten ovenfor, som netop den nye CSS løser). Tabellens egen scrollbar
// skjules kun, mens skinnen (RAIL) viser den nederst på skærmen.
// FRAME_BOX: fallback (Safari, iPhone, Firefox): en boks hvis højde måles fra
// rammens egen top (inline max-height), ikke den faste --table-sticky-offset.
export const FRAME_PAGE = "overflow-x-auto overflow-y-clip data-[rail=on]:[scrollbar-width:none]";
export const FRAME_BOX = "overflow-auto";
// FRAME_FLAT: fallback på lave skærme (telefon på tværs): kun vandret rul, siden ruller lodret.
export const FRAME_FLAT = "overflow-x-auto";
// Skinnen: en tom rulleflade i tabellens bredde, sticky over bundmenuen
// (--cz-mobile-nav-offset, målt af MobileQuickNav). Hairline, ingen skygge.
export const RAIL =
  "sticky z-table-corner overflow-x-scroll overflow-y-hidden border-t border-cz-border bg-cz-card [scrollbar-color:var(--border-strong)_transparent]";
export const TABLE = "w-full border-collapse";
// Count-linjen under tabellen ("Showing 8 of 412 riders").
export const COUNT = "mt-2 font-data text-xs text-cz-3";

// Mobil-pin: navnekolonnen holder ~148px mens numerik scroller under den.
// Ingen z-index her med vilje (#4747): en sticky TOP-header og en sticky
// VENSTRE-kolonne kombineres nu i alle DataTable-tabeller, og #2952s lokale
// table-head/table-col-skala kraever at hver rolle faar sin EGEN z-klasse
// (thClass laegger allerede z-table-head paa alle header-celler via `base`;
// tdClass laegger z-table-col paa nedenstaaende). To z-index-utilities paa
// samme element ville vaere en cascade-kaprace mod Tailwinds output-raekkefoelge.
const STICKY = "sticky left-0 min-w-[148px] border-r border-cz-border";
// #9011: handlings-/byd-blokken står fast i højre kant på computer, mens evnerne
// ruller under den. Samme opake baggrund + hairline som navnekolonnen, spejlet.
const STICKY_END = "sticky right-0 border-l border-cz-border";

// Sticky-celler SKAL være opake (kolonner scroller ind under dem). I dark theme
// er --success-bg/--danger-bg translucente, så tinten lægges som gradient oven
// på en opak --bg-card-bund i sticky-celler.
export const ZONES = {
  success: {
    cell: "bg-cz-success-bg",
    stickyCell:
      "bg-cz-card bg-[linear-gradient(var(--success-bg),var(--success-bg))]",
    edgeTop: "border-t-2 border-t-cz-success/40",
    edgeBottom: "border-b-2 border-b-cz-success/40",
    pill: "bg-cz-success-bg text-cz-success",
  },
  danger: {
    cell: "bg-cz-danger-bg",
    stickyCell:
      "bg-cz-card bg-[linear-gradient(var(--danger-bg),var(--danger-bg))]",
    edgeTop: "border-t-2 border-t-cz-danger/40",
    edgeBottom: "border-b-2 border-b-cz-danger/40",
    pill: "bg-cz-danger-bg text-cz-danger",
  },
};

// #2849 bølge 6 (ejer-feedback 25/7): `compact` halverer den vandrette gutter
// (px-4 -> px-2) for kolonner der kun bærer ét kort tal. De 15 evne-kolonner er
// 28px brede med 32px luft imellem sig, hvilket spreder rytterdatabasen og
// truppen ud og gør dem svære at skanne på tværs. Navn/hold/status-kolonner
// beholder px-4 — dér ER luften det der adskiller læsbar tekst.
// #2906 (ejer-feedback 25/7): `dense` halverer den LODRETTE cellepolstring
// (py-[13px] -> py-[7px], header py-3 -> py-2) for tabeller hvor rækketallet er
// det der tæller — truppen viser 30 ryttere, og ~48px rækker gav ~1450px side.
// Opt-in pr. tabel, så T2's default-rytme (13px) er uændret alle andre steder.

// Vandret gutter i tre trin (bredest → smallest):
//   default  px-4 — tekstkolonner; luften ER det der adskiller ordene
//   compact  px-2 — kolonner der bærer ét kort tal/element (#2849 bølge 6)
//   tight    px-1 — en MATRIX af tal-celler, hvor nabo-cellerne skal læses
//                   som én blok (de 15 evner). Ejer-feedback 25/7 på #2888/#2906:
//                   px-2 stod stadig "for langt fra hinanden". Selve tal-badgen
//                   har sin egen baggrund, så adskillelsen kommer fra farven,
//                   ikke fra luften. `tight` vinder over `compact`.
// #4982: `tight` er luften MELLEM matrix-cellerne, ikke luften mod kortets
// kant. Staar en tight kolonne yderst (Mit hold > Evner: den sidste evne), fik
// den kun 4px til hairline-rammen, og tallet klistrede til kanten. Den yderste
// celle faar derfor samme kant-luft som resten af raekken (compact-trinnet, 8px).
// Header og celle faar samme klasse, saa hoejrestillede tal stadig flugter.
// TASTE-tabel (ejer 4/12, Discord: "evnekolonnerne skal stå tættere"):
// `tight: "matrix"` er evne-matrixens eget trin, px-0.5 (2+2 = 4 px mellem to
// tal-brikker). Brikken (AbilityValue) har sin egen farve, så luften behøver
// ikke adskille dem. Yderste kolonne beholder kant-luften fra #4982.
// Ejer 4/12 (billede af Mit hold): overskriften skal stå lige over sin brik.
// Højrestillet tekst flugtede kun højre kant, og en 3-bogstavs overskrift er
// smallere end brikken, så midterne stod forskudt. Matrix-kolonnen centrerer
// derfor både overskrift og brik, så midte = midte.
function align(numeric, tight) {
  if (tight === "matrix") return "text-center";
  return numeric ? "text-right" : "text-left";
}

function gutter(compact, tight) {
  // `w-px`: kolonnen krymper til brikken, så en bred tabel (Mit hold) giver
  // den ekstra bredde til navnet i stedet for at sprede brikkerne ud.
  if (tight === "matrix") return "w-px px-0.5 last:pr-2";
  if (tight) return "px-1 last:pr-2";
  return compact ? "px-2" : "px-4";
}

// #4747: `sticky top-0 z-table-head` paa ALLE header-celler (ikke kun den
// pinnede navnekolonne) — hele overskriftsraekken laases i toppen ved lodret
// scroll. Hjoernecellen (col.sticky) faar OGSAA `left-0` via STICKY nedenfor,
// saa den staar fast paa begge akser (top+venstre) samtidig.
// #5102 (D-047): `stickyHeader: false` slaar den laaste overskriftsraekke fra.
// To-lags-mobiltilstanden bestaar af TO separate tabeller side om side; hvis kun
// den ene theads sticky-forankring virker (den vandrette scroller om datablokken
// er selv en scroll-container, jf. #4747-noten ovenfor), glider de to headere fra
// hinanden. Begge slaar den derfor fra og scroller sammen i den fælles lodrette
// scroller. Desktop og mobil-standardtilstanden er uaendrede (default true).
// #9147: de fastlåste hjørneceller (navn til venstre, handling/byd-blok til
// højre) får et lag over resten af overskriften. Med ét fælles table-head-lag
// malede de senere <th> oven på "Rytter", når tabellen blev rullet vandret.
/** @param {{ numeric?: boolean, sticky?: boolean, stickyEnd?: boolean, compact?: boolean, tight?: boolean | "matrix" | "beforeMatrix", dense?: boolean, stickyHeader?: boolean, wrap?: boolean }} [opts] */
export function thClass({ numeric = false, sticky = false, stickyEnd = false, compact = false, tight = false, dense = false, stickyHeader = true, wrap = false } = {}) {
  const layer = sticky || stickyEnd ? "z-table-corner" : "z-table-head";
  const base =
    `${wrap ? "wrap-break-word" : "whitespace-nowrap"} bg-cz-card ${gutter(compact, tight)} ${dense ? "py-2" : "py-3"} font-data text-2xs font-semibold uppercase tracking-[.06em] text-cz-3 ${SENTENCE_CASE} ${stickyHeader ? `sticky top-0 ${layer}` : ""}`;
  return [base, align(numeric, tight), sticky ? STICKY : "", stickyEnd ? STICKY_END : ""]
    .filter(Boolean)
    .join(" ");
}

// Zone-kanter (2px semi-opaque separator) ERSTATTER den ordinære 1px toplinje
// på boundary-rækken — to border-top-utilities på samme celle er udefineret.
/** @param {{ numeric?: boolean, sticky?: boolean, stickyEnd?: boolean, zone?: string | null, edgeTop?: boolean, edgeBottom?: boolean, compact?: boolean, tight?: boolean | "matrix" | "beforeMatrix", dense?: boolean }} [opts] */
export function tdClass({ numeric = false, sticky = false, stickyEnd = false, zone = null, edgeTop = false, edgeBottom = false, compact = false, tight = false, dense = false } = {}) {
  const z = ZONES[zone];
  const rules = [
    z && edgeTop ? z.edgeTop : "border-t border-cz-border",
    z && edgeBottom ? z.edgeBottom : "",
  ];
  const pinned = sticky || stickyEnd;
  const bg = z ? (pinned ? z.stickyCell : z.cell) : pinned ? "bg-cz-card group-hover:bg-cz-subtle" : "";
  return [
    `${gutter(compact, tight)} ${dense ? "py-[7px]" : "py-[13px]"} text-sm text-cz-1`,
    align(numeric, tight),
    numeric ? "font-data tabular-nums" : "",
    sticky ? `${STICKY} z-table-col` : "",
    stickyEnd ? `${STICKY_END} z-table-col` : "",
    bg,
    ...rules,
  ]
    .filter(Boolean)
    .join(" ");
}

// #9447: den faste sumlinjes tekst (TABLE_STANDARD §6). Standarden er ren CSS: feltet
// ønsker tekstens fulde bredde, men kræver ingen (minmax(0, max-content)). Er der plads,
// står summen på én linje; ellers falder CZ$ ned under tallet. Et tal brydes aldrig.
// På telefon tager navnekolonnen al overskydende plads (w-full), så ønsket intet ændrer der.
// `data-fit` sættes af SummaryRow.tsx:
//   wide: tabellen kan rulle vandret, så hele tallet tæller med i kolonnens bredde. CZ$ må stadig
//         falde ned under det, så summerne ikke skubber de sidste kolonner ud (ejer 17/12).
//   none: kun mens den virtualiserede krop måler rækkernes egne bredder (withoutSums).
//   rows: nødform, når to tekster ellers ville støde sammen: 11 px på hver sin linje.
// `fill` (#9329): den færdige tabel er så bred som sit indhold, så et ønske ville gøre kolonnen
// bredere. Her kræver summen kun sit bredeste ord og fylder ellers den kolonne, der er.
/** @param {{ label?: boolean, numeric?: boolean, tight?: boolean | "matrix" | "beforeMatrix", keep?: boolean, fill?: boolean }} [opts] */
export function summaryTextClass({ label = false, numeric = false, tight = false, keep = false, fill = false } = {}) {
  return [
    fill ? "w-min min-w-full" : "",
    // `keep` (#9447, ejer 18/12): på computer kræver kolonnen altid hele summens bredde, så tal
    // og enhed ikke brydes. På telefon gør kolonnen ikke navnene smallere; summen må i stedet
    // bruge luften til venstre, og støder den ind i en anden, står de i hver sin række.
    // Uden `keep` ønsker summen kun sin bredde og kræver den først ved vandret rul.
    `grid grid-cols-[minmax(0,max-content)] ${keep ? "sm:grid-cols-[minmax(min-content,max-content)]" : ""}`,
    // Matrix-kolonner har kun 4 px imellem sig; to gennemsnit skal have 8.
    tight === "matrix" ? "justify-center justify-items-center px-0.5" : numeric ? "justify-end justify-items-end" : "justify-start justify-items-start",
    label ? "" : "group-data-[fit=wide]/sum:grid-cols-[minmax(min-content,max-content)] group-data-[fit=rows]/sum:whitespace-nowrap",
  ]
    .filter(Boolean)
    .join(" ");
}

// Nødformens celle. Også en side, der selv har sat en størrelse inde i summen, følger med ned.
const SUMMARY_ROWS =
  "group-data-[fit=rows]/sum:align-top group-data-[fit=rows]/sum:[&_[data-sum-text]]:text-2xs group-data-[fit=rows]/sum:[&_[data-sum-text]_*]:text-[length:inherit] group-data-[fit=rows]/sum:[&_[data-sum-text]]:leading-4";

// #9447: sumlinjens celle (dataTable/SummaryRow.tsx). Flade og topkant tegnes af
// ::before, fordi en celles egne kanter og runde hjørner ikke følger med en sticky
// celle i en tabel med `border-collapse`. Topkanten er en hairline, ingen skygge.
// 40 px høj på én linje. Telefonen: runde hjørner kun øverst, hairline hele vejen rundt.
/** @param {{ label?: boolean, numeric?: boolean, sticky?: boolean, stickyEnd?: boolean, compact?: boolean, tight?: boolean | "matrix" | "beforeMatrix", placement?: "page" | "box" | "static", mobile?: boolean, first?: boolean, last?: boolean, space?: string | null }} [opts] `space` = rækkernes egen luft (#9329) */
export function summaryCellClass({ label = false, numeric = false, sticky = false, stickyEnd = false, compact = false, tight = false, placement = "static", mobile = false, first = false, last = false, space = null } = {}) {
  const fixed = placement !== "static";
  const floating = mobile && fixed;
  return [
    label ? `text-left text-xs font-semibold ${fixed ? "" : "leading-5"} text-cz-2 font-data ${space ?? (mobile || compact ? "px-2" : "px-4")}` : `${floating ? "text-xs" : "text-sm"} font-[650] text-cz-1 ${space ?? gutter(compact, tight)} ${align(numeric, tight)}`,
    "py-2.5",
    !fixed && (label || numeric) ? "whitespace-nowrap" : "",
    fixed ? `h-10 leading-4 group-data-[fit=none]/sum:max-w-0 ${SUMMARY_ROWS}` : "",
    numeric ? "font-data tabular-nums" : "",
    fixed ? "sticky" : "relative",
    // Etiketten ligger kun over tallene, når de ruller ind under den.
    stickyEnd ? "z-table-corner" : "z-table-head",
    sticky ? "group-data-[fit=wide]/sum:z-table-corner" : "",
    stickyEnd ? "right-0" : "",
    "before:absolute before:inset-0 before:-z-10 before:border-t before:border-cz-table-sum-rule before:bg-cz-table-sum before:content-['']",
    // #9329: brudte kolonnebredder gav lyse streger mellem cellerne; fladen når ind over naboen.
    space && !last ? "before:-right-px" : "",
    floating && first ? "before:rounded-tl-cz before:border-l" : "",
    floating && last ? "before:rounded-tr-cz before:border-r" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// #9447: links og knapper i rækkerne må ikke ende bag den faste sumlinje, når de får
// fokus (Tab eller piletaster). Linjen er 40 px, 52 px når CZ$ står under tallet, og 16 px
// mere pr. linje i nødformen: 68 px med en lang etiket på 320 px, højst 84 px (fire linjer).
// 6rem dækker det og luft til skinnen, også med stor tekst.
export const SUMMARY_FOCUS_ROOM =
  "[&_:is(a,button,input,select,textarea,[tabindex])]:[scroll-margin-bottom:calc(var(--cz-mobile-nav-offset,0px)_+_6rem)]";

// Zone-tintede rækker har ingen hover-highlight (spec: no hover on tinted rows).
export function trClass(zone = null) {
  return zone ? "" : "group transition-colors duration-150 hover:bg-cz-subtle";
}

// #2849 bølge 1 — rowProps-hook (DataTable): merger caller-leverede <tr>-props
// (ref/onClick/className/…) OVEN PÅ den zone-afledte trClass(zone). className
// KONKATENERES EFTER trClass(zone), så en caller-klasse (fx en selektions-ring)
// kan style oven på zone-tint/hover uden selv at kende zone-klassen. Øvrige
// props (onClick, ref, style, data-*, …) spredes uændret.
export function mergeRowProps(zone, rowProps) {
  const base = trClass(zone);
  if (!rowProps) return { className: base };
  const { className: extra, ...rest } = rowProps;
  return { ...rest, className: [base, extra].filter(Boolean).join(" ") };
}

// text-3xs uppercase zone-/status-pill (radius 4px, tone-bg + tone-tekst).
export function zonePillClass(tone = "neutral") {
  const toneCls = ZONES[tone]?.pill ?? "bg-cz-subtle text-cz-2";
  return `inline-block whitespace-nowrap rounded px-1.5 py-0.5 font-data text-3xs font-bold uppercase tracking-[.06em] ${SENTENCE_CASE} ${toneCls}`;
}
