# UI-mønsterinventar: "for mange mentale modeller"

Målt på worktree `taste-designsystem-fe6a5a` (HEAD 763757e4d), `frontend/src`, ekskl. `*.test.*`, `__fixtures__`, `.d.ts`.
Alle tal er maskinoptalt (se §4 for metode) og kan genskabes. Vurderinger af "mentale modeller" er mit skøn og er markeret som sådan.

**Omfang:** 1.164 kildefiler (js/ts/jsx/tsx), heraf 557 jsx/tsx; 511 jsx/tsx uden for `components/ui/` (kaldt "ikke-ui" nedenfor), 97 filer i `pages/` (71 sidefiler `*Page.*`). 260 af 511 ikke-ui-filer (85 af 97 i `pages/`) importerer mindst én ui-primitiv, så biblioteket er udbredt, men ikke eneste vej.

**Vigtig kontekst (verificeret):** designsystemet er allerede delvist token-låst. `index.css` `@theme inline` sletter `rounded-xl/2xl/3xl` og `backdrop-blur`; `scripts/lint-ui-slop.mjs` + `check-anti-slop.mjs` med ratchet-baselines (`scripts/ui-slop-baseline.json`, `anti-slop-baseline.json`) blokerer nye emoji/skygge/gradient/pile. `rounded-md/lg/xl` = 0 forekomster. Tallene under viser derfor RESTEN, ikke et system uden værn. `KitchenSinkPage.jsx` (`/ui`) er et showcase og pumper tallene op (fx 23 `<Button`, 38 `title=`); den er ikke trukket fra, medmindre andet står.

---

## 1) Resumé-tabel

"Brugere" = antal ikke-ui-filer der importerer/bruger den kanoniske komponent. "Håndrullede" = forekomster uden om den. "Opskrifter" = visuelt distinkte klasse-signaturer (min. tal; heuristisk gruppering). "Mentale modeller" = mit skøn over hvor mange adskilte måder spilleren møder mønsteret.

| Mønster | Kanonisk komponent | Brugere (filer) | Håndrullede varianter | Distinkte opskrifter | Mentale modeller (skøn) | Værst ramte |
|---|---|---|---|---|---|---|
| Knapper | `ui/Button` + `buttonClass()` | 143 (`Button`), 49 (`buttonClass`) | 690 rå `<button>` i 228 filer (57 % af alle knapper) | 12 grupper; 480 forskellige normaliserede klasse-strenge | 7 | BoardPage (23), TransfersPage (23), RiderStatsPage (21), AuctionsPage (17) |
| Kort/paneler | `Card`, `Section` | 57 (`Card`), 82 (`Section`) | 240 kort-tags (`bg-cz-card`+border) i 134 filer | 8+ padding-varianter, 3 radier, 2 skygge/bjælke-varianter | 4 | RiderProfile-faner, DeadlineReadinessSection, AcademyPnl, FinanceForecastCard |
| Tabeller | `DataTable`, `Table/Tr/Th/Td`, `SortableTh` | 24 + 12 + 13 | 65 rå `<table>` (47 filer), 226 rå `<th>` (46 filer) | 19 tabel-signaturer, 8+ th-opskrifter | 5 | EconomyAdminSection, TeamPalmaresTab, FinanceForecastCard, SeasonMatrix, TodayR5 |
| Faner/skiftere | `Tabs`, `Segmented` | 27 + 22 | 10 filer med eget `role="tablist"`, 56 skifte-knapper (47 filer) | 5 | 5 | RiderProfileTabs, StaffProfileTabs, BoardPage, TeamPage, TransfersPage |
| Filtre/søgning | `FilterBar`, `Input`, `Select`, `Chip` | 7 + 20 + 44 + 2 | 61 rå `<select>`, 91 rå tekst-`<input>`, 15 egne søgefelter | 4-5 | 5 | RiderFilters, AuctionsPage, TransfersPage, V6StartList, admin |
| Sidehoveder | `PageHeader` | 38 (37 sider) | 13 sider med eget `<h1>`, 20 uden hverken (mest undersider) | 9 h1-opskrifter | 5 | admin-sider, T3-heroer, Landing/Legal/Auth |
| Tomme tilstande | `EmptyState` | 82 | ca. 110 inline-tomme (`<p>` 63, `<div>` 22, Section 12, tr/Tr 11) | 5 | 4 | SeasonFinanceReportPanel (14 ens `<p>`), TeamPalmaresTab, AcademyPnl, RiderResultsTab |
| Loading | `PageLoader`, `SkeletonLines`, `Skeleton`, `Spinner` | 49 + 59 + 11 + 7 | 12 rå `animate-spin`, 35 loading-grene der returnerer rå `<div>`, 10 `<p>`, 5 egne skeleton-komponenter, 72 `t("…loading")`-tekster | 7 | 6 | AuctionsPage, TeamPage, RiderStatsPage, Team*Tab-komponenter |
| Fejltilstande | `ErrorState` | 71 | 52 danger-`<div>`-bokse + 48 røde `<p>`-linjer | 5 | 4 | BoardPage (28 `text-cz-danger`), RiderStatsPage, TransfersPage (23 `bg-cz-danger-bg`) |
| Tal-celler | `lib/intl.js formatNumber`, `lib/marketValues.js formatCz`, klasserne `tabular-nums`/`font-mono`/`font-data` | formatNumber 455 kald/105 filer, formatCz 58/16 | 64 `toLocaleString(` (59 med hårdkodet locale, 15 filer), 11 `Intl.NumberFormat`, 153 linjer med literal `CZ$`, 121 `.toFixed(` | 3 formaterings-veje, 3 klassenavne til samme CSS | 2 visuelt, 3 i kode | AdminEconomyTab (20 toLocaleString), EconomyAdminSection, FinancePage (32 formatNumber) |
| Rytternavne | `RiderLink` (+ `RiderNameCell`, `NationCell`, `components/Flag`) | RiderLink 50 filer, RiderNameCell 10, NationCell 12, Flag 35 | 15 rå `to=/riders/…` (12 filer), 176 linjer `firstname…lastname` i 59 filer uden fælles helper | 5 | 4 | ActivityPage, SeasonEndPage, YouthSquadTable, AuctionHistoryPage |
| Badges/chips/pills | `StatusBadge`, `CategoryTag`, `Chip`, `ZonePill` | 10 + 6 + 2 + 7 | 171 håndrullede badge-spans i 94 filer, ca. 37 navngivne lokale Badge/Chip/Tag/Pill-komponenter | 50+ klasse-signaturer; 4 radier | 6 | AuctionsPage (17), RaceSelectionPanel, TransfersPage, PlannerDrawer |
| Modaler/dialoger | `Modal`, `DialogSurface` | 29 (41 brug) | 21 `fixed inset-0` (20 filer, 19 spillervendte), 19 `role=dialog` | 4 | 4 | Academy*ConfirmModal, BidConfirmModal, LoanConfirmModal, CookieBanner, BoardPage |
| Tooltips/popovers | `Tooltip`, `RiderHoverCard` (via RiderLink) | Tooltip 9; hover-kort 50 | 286 native `title=` på DOM-tags (124 filer), 5 egne popovers, 29 `group-hover:` | 4 mekanismer | 4 | FinanceForecastCard, RaceDetailPage, CompareDrawer, SeasonMatrix |
| Formularer | `Field`, `Input`, `Select`, `Textarea`, `Checkbox`, `Toggle`, `AmountInput` | 8 / 20 / 44 / 11 / 12 / 8 / 6 | 128 rå `<input>` (53 filer), 61 rå `<select>`, 177 rå `<label>` (57 filer), 44 rå checkbox | 3 | 3 | EconomyAdminSection, AdminEconomyTab, FounderSupporterWaitlistForm, FatigueRulePanel |

Tværgående: radius, skygge, emoji, ikoner, bredde: se §2.15-2.19 og §3.

---

## 2) Mønstre i detaljer

### 2.1 Knapper

**Kanonisk:** `components/ui/Button.jsx` (4 varianter primary/secondary/ghost/danger × sm/md/lg, defineret i `ui/buttonStyles.js`) og `buttonClass()` til `<a>`/`<Link>`/`<button>`.
**Brugere:** `Button` importeres af 143 ikke-ui-filer (60 i pages). `buttonClass` af 49 (20 pages). `<Button` 517 forekomster/171 filer; `buttonClass(` 99 kald; heraf 35 på rå `<button>`.
**Håndrullet:** 690 rå `<button>` i 228 filer (574 i 207 filer hvis admin/KitchenSink/Preview trækkes fra). Kun 35 af de 690 bruger `buttonClass()`. 6 har ingen className. Grupperet efter klasse-signatur (heuristik, `btn2.mjs`; en knap tælles kun i én gruppe):

| # | Opskrift (klasse-signatur) | Antal | Filer | Eksempler |
|---|---|---|---|---|
| 6 | Sekundær-lookalike: `bg-cz-subtle border border-cz-border px-3 py-1.5 rounded-cz text-cz-2 text-xs` (varierende px/py/tekststørrelse) | 121 | 72 | `components/AcademyReleaseConfirmModal.jsx:74`, `AcademyTransferConfirmModal.jsx:298`, `BidConfirmModal.jsx:85`, `CompareDrawer.jsx:150` |
| 7 | Tekstlink-knap: `underline` eller `text-cz-accent-t text-xs font-medium`, ingen ramme | 102 | 65 | `AuctionsFirstBidHint.jsx:46,54`, `BoardEmptyState.jsx:75`, `DashboardCustomizeMenu.jsx:42` |
| 12 | Andet (kun tekstfarve/størrelse, ofte uden padding) | 103 | 59 | `CookieBanner.jsx:79,137,145`, `CompareSelection.jsx:42` |
| 11 | Hele rækker/kort som knap (`w-full text-left grid/flex`) | 88 | 55 | `AcademyReleaseConfirmModal.jsx:83`, `components/race/AttackStory8045.tsx:155` |
| 4 | Guld-tint: `bg-cz-accent/10 border border-cz-accent/40 px-3 py-2 rounded-cz text-cz-accent-t` (ofte aktiv-tilstand i skifter/chip) | 76 | 45 | `CompareSelection.jsx:11`, `FinanceForecastCard.jsx:318`, `RiderFilters.jsx:441`, `admin/sections/BetaToolsSection.jsx:48` (13 identiske) |
| 10 | Ikon-/luk-knap (`p-1`/`w-8 h-8`, kun ikon) | 69 | 47 | `CompareDrawer.jsx:116`, `NpsPrompt.jsx:80`, `Layout.jsx:1110` |
| 5 | Status-/danger-/success-farvet knap med egen ramme (`bg-cz-success-bg border-cz-success/25`) | 35 | 13 | `pages/TransfersPage.jsx:350` (4 ens), `board/BonusOfferCard.jsx:40`, `planning/SeasonMatrixView.tsx:178` |
| 9 | Ramme-knap uden fyld | 32 | 22 | `admin/DeadlineReadinessSection.jsx:97,159`, `forum/ForumImageAttachments.jsx:50` |
| 3 | Håndrullet guld-primær: `bg-cz-accent … text-cz-on-accent` | 20 | 13 | `FeedbackModal.jsx:114`, `admin/EconomyAdminSection.jsx:363,660,873` |
| 1 | `buttonClass()` på `<button>` (korrekt) | 35 | 21 | `BidConfirmModal.jsx:93`, `BoardEmptyState.jsx:67` |
| 8 | Pille/chip-knap (`rounded-full`) | 3 | 3 | `OnboardingModal.jsx:35`, `forum/ForumImagePicker.jsx:129` |
| 2 | Uden className | 6 | 5 | `messages/MessagesPanel.jsx:326` |

Radius på de rå knapper: 5px (`rounded-cz`/`rounded`) overvejende, 4 med `rounded-full`. Mest brugte enkelt-strenge: `font-medium text-cz-accent-t text-xs` ×15; `bg-cz-accent/10 border border-cz-accent/40 px-3 py-2 rounded-cz text-cz-accent-t text-xs w-full` ×13; `bg-cz-subtle border border-cz-border flex-1 font-bold px-4 py-2.5 rounded-cz text-cz-2 text-sm` ×6 (identisk modal-annuller-knap i flere modaler).
**Top-steder (rå `<button>` pr. fil):** `pages/BoardPage.jsx` 23, `pages/TransfersPage.jsx` 23, `pages/RiderStatsPage.jsx` 21, `components/admin/EconomyAdminSection.jsx` 17, `pages/AuctionsPage.jsx` 17, `components/admin/sections/BetaToolsSection.jsx` 14, `components/training/r5/TodayR5.tsx` 14, `components/race/RaceTacticsTab.jsx` 11.
**Vurdering:** kanonisk sæt = 4 varianter. Spilleren møder derudover: grå sekundær-lookalike (afviger i padding/tekststr.), underlinet/guld tekstlink, guld-tint toggle, status-farvet knap, ikonknap, række-som-knap = **ca. 7 mentale modeller**. Håndrullet guld-primær (20) er TASTE "én gold primary"-risiko.

### 2.2 Kort/paneler

**Kanonisk:** `ui/Card`, `ui/Section` (+`SectionHeader`, `SectionStack`, `SectionAction`, `CollapsibleSection`, `HeroStats`).
**Brugere:** `Section` 82 filer (294 elementer, 100 filer incl. ui-interne), `SectionHeader` 71, `Card` 57 (126 elementer), `SectionStack` 21, `HeroStats` 10, `CollapsibleSection` 3.
**Håndrullet:** 240 `div/section/article/aside/li/details` med `bg-cz-card` + `border` i 134 filer (24 sider). Radius: 212 `rounded-cz` (5px), 10 bare `rounded` (4px), 3 `rounded-full`, 15 ingen. Padding: `p-5` 35, `p-4` 14, `p-6` 13, `p-3` 7, `p-8` 1, 62 med px/py-kombinationer (`px-4 py-3` 10, `px-3 py-2` osv.), 106 uden `p-` på selve kortet. Signaturer (top): `div|ingen-p|5px` 73 (42 filer); `div|p-5|5px` 33 (19 filer); `section|ingen-p|5px` 16 (15 filer); `div|px-3 py-2|4px` 10 (alle i `admin/DeadlineReadinessSection.jsx:126-138`); `div|p-4` 9; `div|px-4 py-3` 8; `div|p-6|shadow` 6 (modal-flader).
Varianter der bryder TASTE: venstrebjælke `border-l-2/3/4` 11 forekomster/7 filer (`pages/ForumPostPage.jsx` ×4, `FounderSupporterPage.jsx` ×2 …); skygge på kort (se 2.16); farvet ramme-kort (`border-cz-accent/40`, `border-cz-danger/…`) `AuctionsFirstBidHint.jsx:19`, `OnboardingProgressCard.jsx:122`, `BoardEmptyState.jsx:25`, `FinanceFirstVisitHint.jsx:17`, `klub/StaffPanel.jsx:77`.
**Top-steder:** `components/admin/DeadlineReadinessSection.jsx` 10, `components/rider/profile/RiderTrainingTab.jsx` 9, `RiderDevelopmentTab.jsx` 7, `components/race/RaceTacticsTab.jsx` 6, `RiderInterestTab.jsx`/`RiderPalmaresTab.jsx`/`RiderPhysiologyTab.jsx` 6 hver, `components/training/r5/ProgramWeekV2.tsx` 6, `AcademyPnl.jsx:90`, `TeamPalmaresTab.jsx:135,149`.
**Vurdering:** `Card/Section` er klart dominerende (ca. 420 brug mod 240 rå), og 5px-radius holder (88 %). Mentale modeller: Card/Section hairline; rå `p-4/5/6`-kort; statusfarvet banner-kort; modal-/popover-flade med skygge = **4**.

### 2.3 Tabeller (inkl. sortering, sticky, mobil)

**Kanonisk:** `ui/DataTable` (kolonne-config, `sticky:true` entity-kolonne, mobil-chips via `mobileTableColumns.ts`, `dense`, `toolbar`, `empty`), `ui/Table` (`Table/Tr/Th/Td/JerseyDot`), `ui/SortableTh` (`RiderSortTh` re-eksporterer), `lib/useTableSort.js`.
**Brugere:** DataTable 24 importerende filer (36 elementer/32 filer). Table-primitiv 12 filer (18 `<Table`; `Th` 11). `SortableTh` 13 importerende filer; `<SortTh|RiderSortTh|SortableTh>` 100 elementer/20 filer. `useTableSort` 9 filer.
**Håndrullet:**
- 65 rå `<table>` i 47 filer; 77 `<thead>` i 56 filer; 226 rå `<th>` i 46 filer.
- Tabel-signaturer (klasse-streng sorteret): `text-xs w-full` 27 (18 filer), `text-sm w-full` 9 (8), `w-full` 4, `border-collapse w-full` 4, `TABLE`-konstant 3, `border-collapse` 2, `border-collapse text-xs w-full` 2, `table-fixed`-varianter 6, `min-w-[420|480|580|640|760|1150px]` 6, `block border-collapse md:table w-full` 1 (`components/planner/PlannerSquad.jsx:275`) osv. = 19 distinkte.
- Rå `<th>`-opskrifter: `py-2` 83, `py-1` 62, uden py 38, `py-1.5` 16, uppercase `text-xs py-2` 12, uppercase `text-2xs py-3` 4 … (mindst 8; TASTE kræver sentence-case `text-2xs`).
- Sortering: egen `useState` sort-par i 25 filer (32 par), egne `toggleSort/handleSort`-funktioner i 23 filer, kun 9 filer bruger `useTableSort`; `aria-sort` kun i 5 filer (`tactics/TacticsRiderTable.tsx`, `training/DevelopmentTabXp.tsx`, `TrainingTodayTable.tsx`, `TodayR5.tsx`, `RiderRankingsPage.jsx`) - alle egen-implementeret. Ni sort-hjælpere i `lib/` (`riderSort`, `riderTableSort`, `riderColumnSort`, `trainingSort`, `teamDevelopmentSort`, `auctionHistorySort`, `raceCalendarSort`, `reputationSort`, `useTableSort`).
- Sticky: `sticky top-*` 17 forekomster/16 filer (mest tab-/switcher-barer, ikke tabelhoveder); DataTable fastgør i stedet entity-kolonnen (`sticky:true`).
- Mobil: DataTable har mobil-chip-kolonner; alle andre bruger `overflow-x-auto` (69 forekomster/53 filer) eller `SCROLLER` (19/8 filer), dobbelt-rendering `hidden md:block|table|flex|grid` 31 forekomster/12 filer (`admin/EconomyAdminSection.jsx` 10, `AuctionHistoryPage.jsx` 4, `TransfersPage.jsx` 4), `md:hidden` 15/11. Egen `cz-table`-klasse: 10/4 (`AuctionsPage.jsx:72,1741,1752,1894`, `TransfersPage.jsx:41,70,1028,2023`).
**Top-steder:** `components/admin/EconomyAdminSection.jsx` (7 rå tabeller), `components/admin/ValuationV4PreviewSection.jsx:136,168`, `components/TeamTransferHistoryTab.jsx:168`, `components/TeamPalmaresTab.jsx:156`, `components/TeamResultsTab.jsx:196`, `components/FinanceForecastCard.jsx:498`, `components/racehub/SeasonMatrix.jsx:461,521`, `components/training/r5/TodayR5.tsx:949` (`min-w-[1150px]`), `pages/HallOfFamePage.jsx:249,315`, `pages/RacePointsPage.jsx:227`.
**Vurdering:** 5 modeller: DataTable (mobil-chips, sticky navn), `Table`-primitiv, rå tabel med lokal opskrift (text-xs / text-sm), matrix-/fixed-layout (SeasonMatrix, TodayR5, ProgramWeekV2), og de dual-renderede mobil/desktop-sider. Sortering: 3 modeller (SortableTh+useTableSort, egen state, sorterings-chips/knapper som på TransfersPage).

### 2.4 Faner / skiftere

**Kanonisk:** `ui/Tabs` (`Tabs/TabList/Tab/TabPanel`, WAI-ARIA, pile-navigation), `ui/Segmented`.
**Brugere:** `Tabs` importeres af 27 filer (25 pages): 35 `<Tabs` i 32 filer. `Segmented` 22 filer (7 pages): 37 `<Segmented` i 34 filer.
**Håndrullet:**
- Egen tablist (`role="tablist"`): 11 forekomster/10 filer: `components/rider/profile/RiderProfileTabs.jsx:12`, `components/staff/profile/StaffProfileTabs.jsx:13`, `pages/BoardPage.jsx:2853`, `pages/TeamPage.jsx:1367`, `pages/CalendarPage.jsx:403`, `components/FinanceForecastCard.jsx:316`, `components/racehub/ContextBand.jsx:22`, `components/racehub/PoolPicker.jsx:24,38`, `components/training/r5/ProgramR5Phone.tsx:199`, `components/rider/profile/RiderResultsTab.jsx:114`. `role="tab"` 7 filer; `aria-selected` 13/12 filer; understreget fane `border-b-2` 8 filer (`admin/shared/AdminTabs.jsx`, `RiderProfileTabs.jsx`, `StaffProfileTabs.jsx`, `ForumPage.jsx`, `CalendarPage.jsx` …).
- Knapper der opfører sig som faner/skiftere (`onClick={() => setX(…)}` + aktiv-ternary): 56 knapper/47 filer: `Mode` ×5 (`pages/TransfersPage.jsx:355,538,705`, `RacePointsAdminSection.jsx:187`), `Tab` ×3 (`ActivityPage.jsx:295`, `CalendarPage.jsx:405`, `EconomyAdminSection.jsx:1297`), `Filter` ×3 (`V6StartList.tsx:207`, `AuctionHistoryPage.jsx:311`, `SeasonPlannerPage.jsx:300`), `ActiveSection` ×3 (`HelpPage.jsx:1029,1044`, `RulesPage.jsx:156`), Category, ProblemsOnly, Status osv.
- `activeTab`-state-navne 145 forekomster/28 filer (inkl. dem der bruger `Tabs`).
**Vurdering (skøn):** 5 modeller: `Tabs` (guld-tekst/hairline), `Segmented` (10 % guld-flade), understreget egen fane (profil-faner), pille-/tint-knapper (racehub PoolPicker/ContextBand), og tekst-/sektions-skiftere (Help/Rules).

### 2.5 Filtre/søgning/filterbarer

**Kanonisk:** `ui/FilterBar` (max 3 selects + "flere filtre"), `Input`, `Select`, `Segmented`, `Chip`.
**Brugere:** `FilterBar` 7 filer (`RiderFilters.jsx`, `AuctionsPage.jsx`, `CalendarTable.tsx`, `RaceHistoryLibrary.tsx`, `AdminValuePreviewPage.tsx`, `TradeListPage.tsx`, `admin/survey/SurveyTextTab.jsx`). `Input` 20 filer (17 søgelignende), `Select` 44 filer (97 elementer), `Chip` 2 filer (28 elementer, 23 i `RiderFilters`).
**Håndrullet:** 15 søgelignende rå `<input>` i 8 filer; `type="search"` i 6 filer (`PatchNotesPage.jsx:197`, `RoadmapPage.jsx:420`, `WatchlistPage.jsx:488`, `race/v6/V6ResultsControls.tsx:36`, `V6StartList.tsx:184`, `patchnotes/PatchNotesV2Page.tsx:274`); 61 rå `<select>` i 29 filer (47 med egen klasse, 5 helt uden klasse; kun 9 bruger `fieldStyles`-helper); 128 rå `<input>` i 53 filer. `RiderFilters.jsx` er et eget filterpanel med 12 `<label>`, 23 egne `Chip`, 2 rå range-inputs; `components/rider/SavedFiltersBar.jsx`. Sortering som chips/knapper på `TransfersPage` (TASTE nævner "to sorterings-mekanismer"; 8 `SortableTh` + skifte-knapper i samme fil). `Segmented` bruges som filter i 34 filer, og 47 filer har egne filter-skifte-knapper (se 2.4).
**Vurdering:** 5 modeller: FilterBar-linje, eget stort filterpanel (RiderFilters), rå select/input-rækker i kort/toolbar, skifte-chips, og søgefelt-varianter.

### 2.6 Sidehoveder

**Kanonisk:** `ui/PageHeader` (Inter Tight 20/700, `<h1>` i `PageHeader.jsx:22`).
**Brugere:** 38 filer importerer (37 pages); 56 `<PageHeader` i 40 filer. Af 71 `*Page.*`-filer: 38 har `PageHeader`, 13 har eget `<h1>` uden PageHeader, 20 har hverken (næsten alle er undersider i hubs: `AdminAttribution/Retention/SprintMetrics/Waitlist`, `CalendarPage`, `GlobalRankPage`, `RiderRankingsPage`, `StaffOverviewPage`, `StandingsPage`, `RacePointsPage`, eller T3-sider med hero-komponent: `RiderStatsPage`, `StaffProfilePage`; plus `ActivityPage`, `StrategyPage`, `TradeListPage`, `GraduationDayPage`, `SeasonPlannerPage`).
**Håndrullede `<h1>` (22 filer, 9 opskrifter):**
| Opskrift | Antal | Sted |
|---|---|---|
| T3-hero Bebas `font-display text-[40px] uppercase` | 6 | `RaceDetailPage.jsx:1498`, `TeamProfilePage.jsx:434`, `ManagerProfilePage.jsx:311`, `race/v6/V6RaceHeroCard.tsx:40`, `rider/profile/RiderProfileHero.jsx:330`, `staff/profile/StaffProfileHero.jsx:45` |
| Admin `text-xl font-bold` | 5 | `pages/admin/AdminLayout.jsx:44`, `AdminFairplayPage.jsx:227`, `AdminGrowthPage.jsx:60`, `AdminValueTransitionPage.jsx:235`, `SeasonFinanceReportPanel.jsx:427` |
| Marketing display `text-5xl…7xl` | 4 | `LandingPage.jsx:180`, `FounderSupporterPage.jsx:246`, `KitchenSinkPage.jsx:60`, `SeasonExperiencePreviewPage.jsx:215` |
| Legal display `text-4xl` | 3 | `PrivacyPolicyPage.jsx:111`, `TermsPage.jsx:29`, `TermsPageEn.jsx:27` |
| Auth `text-2xl font-bold` | 1 (+ `LoginPage.jsx:535` ustylet `<h1>`) | `ResetPasswordPage.jsx:136` |
| Andre | 3 | `TeamSetupScreen.tsx:32` (`text-lg`), `annualMeeting/AnnualMeetingPage.jsx:138` (display 34px), `LoginPage` |
**Vurdering:** i manager-appen 3 modeller (PageHeader, T3-hero, admin-egen). Samlet inkl. public/auth/legal: 5.

### 2.7 Tomme tilstande

**Kanonisk:** `ui/EmptyState` (`BlockedNote`, `ReservedBody` til låste flader).
**Brugere:** 82 filer importerer (53 pages); 164 `<EmptyState` i 99 filer. 210 `t()`-nøgler med empty/none/noResults i 97 filer.
**Håndrullet (betingelse → rå tag):** `x.length === 0 ? <p>` 63, `<div>` 22, `<Section>` 12, `<tr>`/`<Tr>` 11, `<span>` 5 vs `EmptyState` 60 i samme mønster. Klasse-signaturer: `text-cz-3 text-sm` ×14 (`SeasonFinanceReportPanel.jsx:251`), `text-cz-3 text-xs` ×3 (`CompareDrawer.jsx:208`), `py-2 text-[13px] text-cz-2` ×3 (`ForumPage.jsx:668`), `py-4 text-center text-cz-3 text-sm` ×2 (`ManagerProfilePage.jsx:410`), `m-0 px-4 py-6 text-center …` (`TeamPalmaresTab.jsx:212`), `bg-cz-subtle/30 italic px-2 py-3 rounded text-center` (`admin/RacePoolSection.jsx:896`), `px-6 py-8 text-center` (`AcademyPnl.jsx:92`). Løse recepter: `text-center + py-4..16` 34 forekomster/22 filer; `italic text-cz-3` 23/17 filer (`pages/admin/AdminDataTab.jsx` ×6).
**Vurdering:** 4 modeller: EmptyState, grå tekstlinje, centreret kursiv/subtle boks, tom `<tr>`.

### 2.8 Loading

**Kanonisk:** `PageLoader` (49 filer/54 elementer), `SkeletonLines` (59 filer/89), `Skeleton` (11/33), `Spinner` (7/9).
**Håndrullet:** 12 rå `animate-spin` (`FinanceForecastCard.jsx:151`, `TeamClubTab.jsx:22`, `TeamPalmaresTab.jsx:93`, `TeamResultsTab.jsx:154`, `TeamSetupScreen.tsx:70`, `TeamTransferHistoryTab.jsx:309`, `rider/RiderManageActions.jsx:56`, `staff/profile/StaffScoutHistoryTab.jsx:32`, `ActivityPage.jsx:284`, `ProfilePage.jsx:1071`, `ResetPasswordPage.jsx:147`, `admin/AdminLayout.jsx:9`), 3 `animate-pulse` (`AuctionsPage`, `DashboardPage`, `RiderStatsPage`), 5 egne skeletons (`TodayStagesStrip.jsx:40`, `admin/growth/GrowthRoadmapTab.jsx:106`, `race/v6/V6RaceFilm.tsx:58`, `training/r5/ProgramR5.tsx:1495`, `ProgramWeekV2.tsx:1295`), 72 `t("…loading")`-tekstlinjer i 41 filer (`AuctionsPage` 7, `TeamPage` 6, `RiderStatsPage` 5, `TrainingPage` 4; `TrainingPage.jsx:2786` rå `<span>`), 8 literal "Loading…" (admin). Loading-gren returnerer: `PageLoader` 27, rå `<div>` 35, `SkeletonLines` 12, `<p>` 10, `Section` 9, `Tr` 5, `Card` 3.
**Vurdering:** 6 modeller: PageLoader, SkeletonLines, Skeleton/egen skeleton, Spinner, ren tekst, tom boks.

### 2.9 Fejltilstande

**Kanonisk:** `ui/ErrorState`: 71 filer (48 pages), 92 elementer/82 filer.
**Håndrullet:** fejl-gren returnerer rå `<div>` 52 (45 filer) og `<p>` 48 (33 filer) mod `ErrorState` 34 (31 filer). 116 `bg-cz-danger-bg` i 48 filer, 412 `text-cz-danger` i 156 filer, 58 `role="alert"` i 44 filer. Opskrifter: `bg-cz-danger-bg border border-cz-danger/30 px-4 py-2.5 rounded-cz text-cz-danger text-sm` (`LoginPage.jsx:813`), `… px-3 py-2 … w-full` (`RiderStatsPage.jsx:2102`), `bg-cz-danger/10 border … px-2.5 py-1.5 text-2xs` (`RiderTrainingTab.jsx:200`), `p-4 flex gap-3` (`CompareDrawer.jsx:147`), `<p class="text-cz-danger text-xs">` ×12 (`FeedbackModal.jsx:142`), `text-sm` ×5 (`TodayR5.tsx:1200`), `mt-1.5 text-cz-danger text-xs` ×5.
**Top-steder:** `pages/BoardPage.jsx` (28 `text-cz-danger`), `RiderStatsPage.jsx` (20), `TransfersPage.jsx` (20 + 23 `bg-cz-danger-bg`), `AuctionsPage.jsx` (19), `FinanceForecastCard.jsx` (15).
**Vurdering:** 4 modeller: ErrorState, rød boks (3 padding-varianter), rød tekstlinje, toast/alert.

### 2.10 Tal-celler

**Helpers (`frontend/src/lib`):** `intl.js` (`formatNumber`, `formatCurrency`, `formatDate`, `formatDateTime`, `formatLocalTime`, `formatRelativeTime`, `currencyForLocale`); `marketValues.js` (`formatCz` = `formatNumber + " CZ$"`); `formatProjectedBand.ts`; `auctionEndTime.js` (formatCountdown m.fl.), `expectedPrizeCalculator.js` (`formatExpectedPrize`).
**Brug:** `formatNumber(` 455 kald i 105 filer (FinancePage 32, XpToday 18, AdminValuePreviewPage 17); `formatCz(` 58 kald i 16 filer; `formatCurrency(` kun 2 (waitlist-forms).
**Omgåelser:** `toLocaleString(` 64 i 19 filer, heraf 59 med hårdkodet locale-streng (`pages/admin/AdminEconomyTab.jsx` 20, `EconomyAdminSection.jsx` 11, `AdminSeasonTab.jsx` 7), `Intl.NumberFormat` 11/7, `.toFixed(` 121/26 (RiderDevelopmentTab 26), 153 linjer med literal `CZ$` i 62 filer (`AdminEconomyTab` 10, `SponsorContractPanel` 8, `TransfersPage` 8, `MyLatestResultCard` 7, `FinancePage` 7).
**Tabulære tal:** tre klassenavne med samme effekt: `tabular-nums` 624/226 filer, `font-mono` 534/123 (omdefineret til Inter Tight + `tabular-nums` i `index.css:1070`), `font-data` 747/201 (samme regel). `cz-num`/`num` 7.
**Vurdering:** visuelt næsten ensartet (1-2 modeller), men 3 formaterings-veje (formatCz-suffix, formatNumber + literal, `toLocaleString` med fast locale) og 3 klassenavne: vedligeholdelses-/locale-risiko frem for synlig forskel. Admin tegner størstedelen af omgåelserne.

### 2.11 Rytternavne-celler

**Kanonisk:** `components/RiderLink.jsx` (+`rider/RiderNameIcon.tsx` hover-kort/kontekstmenu bag flag `rider_hover_card`), `rider/RiderNameCell.jsx`, `rider/NationCell.jsx`, `rider/TeamCell.jsx`, `components/Flag.jsx` (flag-icons CSS). `ui/RiderHoverCard.tsx` er kun nået via `RiderNameIcon`/`RiderContextMenu`.
**Brug:** `<RiderLink` 77 elementer/50 filer (39 importerende); `<RiderNameCell` 12/10 filer; `<NationCell` 14/12; `<TeamCell` 3/3; `<Flag` 50/35 filer; `to=/teams/…` 45/27.
**Omgåelser:** 15 rå `to={`/riders/…`}`/`navigate` i 12 filer (`components/squad/YouthSquadTable.tsx` ×2, `ActivityPage.jsx` ×2, `SeasonEndPage.jsx` ×2, `TeamDevelopmentTab.jsx`, `TeamStatsTab.jsx`, `AuctionHistoryPage.jsx`, `ManagerProfilePage.jsx`, `RiderRankingsPage.jsx`) - disse får ikke hover-kort/menu. `firstname … lastname`-sammensætning 176 linjer i 59 filer, ingen delt `fullName`-helper (0 fundet). Flag-emoji (regional indicators) i 2 filer (`LanguageSwitcher.jsx`, `NationCell.jsx` kommentar). Rytter-badges: `RiderTypeBadge`, `BestRoleTag`, `RiderBadges`, `ConditionChips/InjuryChip`, `LeavingAfterRaceBadge`, `ValueDeltaBadge`, `TalentMark` hver sin komponent.
**Vurdering:** 4 modeller: RiderLink med ikon+hover-kort, RiderNameCell (navn+nation+hold i tabeller), ren tekst/rå link, mini-profil-modal/PlannerDrawer-visning.

### 2.12 Badges / chips / pills / tags

**Kanonisk:** `StatusBadge` (10 filer/30 elementer), `CategoryTag` (6/20), `Chip` (2/28), `ZonePill` (7/9), `BetaBadge`.
**Håndrullet:** 171 spans/divs med `px-.5-2.5 + text-3xs/2xs/xs + rounded + bg/border` i 94 filer; 132 `rounded-full|rounded-cz-pill + px-` i 70 filer; ca. 37 navngivne lokale Badge/Chip/Tag/Pill-komponenter: lokalt 25 (`InlineBadge`, `MovementBadge`, `DirectionBadge`, `HealthBadge`, `Tag`, `IssueStepBadge`, `SquadPill`, `JerseyChip`, `CategoryBadge`, `WinBadge`, `OverAgeBadge`, `InjuredBadge`, `TeamBadge`, `AchievementChip`, `DeltaTag`, `IssueBadge`, `SaveBadge`, `ClubDnaBadge`, `IntentionChip`, `TogglePill`, `ClimbChip`, `TaskChip`, `SuggestionBadge`, `RiderFilters.Chip` …) + 12 eksporterede (`LeaderBadge`, `OnlineBadge`, `ProBadge`, `RaceLevelBadge`, `TrainNowRiderBadge`, `BestRoleTag`, `InjuryChip`, `LeavingAfterRaceBadge`, `RiderBadges`, `RiderTypeBadge`, `ValueDeltaBadge`, `boardroom/StatusPill`).
Signaturer (radius px py tekst vægt case) mest brugte: `cz-pill px-1.5 py-0.5 text-3xs uppercase` 16 (4 filer: `ForumHighlightsCard.jsx:71`, `AuctionHistoryPage.jsx:389`, `AuctionsPage.jsx:321`, `AssistantSuggestionsPanel.jsx:95`); `full px-2 py-0.5 text-3xs` 12 (`NextActionsCard.jsx:88`, `RaceSelectionPanel.jsx:714-728`); `full px-2 py-0.5 text-3xs uppercase` 8; `r5 px-1.5 py-0.5 text-3xs bold uppercase` 6 (`FounderMark`, `ProBadge`, `V6RaceFilm`); `full px-1.5 py-0.5 text-3xs` 6; `cz-pill px-1.5 py-0.5 text-3xs` 5; `full px-2 py-0.5 text-xs` 5 (admin); `r4(bare) px-1.5 text-3xs bold` 4 (`TeamPalmaresTab.jsx:47,54,181`, `RiderPalmaresTab.jsx:77`). Mindst 50 forskellige kombinationer af radius × px × py × tekstløft × vægt × uppercase.
**Top-steder:** `pages/AuctionsPage.jsx` (17 pille-spans), `components/race/RaceSelectionPanel.jsx` (8+6), `pages/TransfersPage.jsx` (7), `components/planner/PlannerDrawer.jsx` (6), `pages/admin/AdminUsersTab.jsx` (6), `components/FinanceForecastCard.jsx` (4).
**Vurdering:** 6 modeller: StatusBadge, CategoryTag, ZonePill, Chip (filter), lille fed uppercase-badge (5px), og afrundede pille-badges (3 varianter pill/full/4px).

### 2.13 Modaler / dialoger / bundark / drawers

**Kanonisk:** `ui/Modal` + `DialogSurface`, `Portal`, `useDismiss`, `Menu/Dropdown`.
**Brugere:** `Modal` 29 filer (7 pages), 41 `<Modal` brug. (`DialogSurface` 1.)
**Håndrullet:** 21 `fixed inset-0` i 20 filer (19 spillervendte): `AcademyReleaseConfirmModal.jsx:31`, `AcademyTransferConfirmModal.jsx:156`, `BidConfirmModal.jsx:47`, `LoanConfirmModal.jsx:34`, `RacePriceModal.jsx:13`, `StartPriceTypoGuardModal.jsx:34`, `ConfettiModal.jsx:27`, `OnboardingModal.jsx:28`, `SetupWizardModal.jsx:97`, `rider/RiderMiniProfileModal.jsx:42`, `staff/ReleaseStaffModal.jsx:31`, `CompareDrawer.jsx:106`, `DashboardCustomizeMenu.jsx:26`, `Layout.jsx:1079`, `planning/BulkActions.tsx:184`, `planning/RaceSheet.tsx:54`, `tactics/mobile/PhoneSheet.tsx:56`, `pages/BoardPage.jsx:2952`, `pages/TeamPage.jsx:296`, admin ×2. 19 `role="dialog"` (18 filer), 14 `aria-modal`. Scrim: 14 `z-modal` uden egen bg, 4 `bg-black/60`, 1 `bg-black/70` (`BoardPage.jsx:2952`) - ui-modal bruger flad scrim. Flade har `shadow-2xl` (9, fx `BidConfirmModal.jsx:50`, `AcademyReleaseConfirmModal.jsx:36`, `CookieBanner.jsx:67`, `OnboardingModal.jsx:32`). Drawers/sheets: `CompareDrawer`, `planner/PlannerDrawer`, `tactics/mobile/PhoneSheet`, `planning/BulkActions`, `RaceSheet`. Popovers med `createPortal` i 5 filer: `racehub/SeasonMatrixCellPopover`, `racehub/AddRiderPopover`, `LanguageSwitcher`, `race/v6/V6EditionSwitch`, `training/r5/ProgramR5(.Phone)`.
**Vurdering:** 4 modeller: ui `Modal`, håndrullet bekræftelsesmodal (shadow-2xl, `p-6`, centreret), drawer/bundark, popover/dropdown.

### 2.14 Tooltips / hover-kort / popovers

**Kanonisk:** `ui/Tooltip` (9 filer, 12 elementer: `rider/ChampionJersey.tsx`, `rider/TalentMark.tsx`, `planning/SquadTable.tsx`, `race/LegacyStageProfileCard.jsx`, `staff/profile/StaffAbilityColumns.jsx` …), `ui/RiderHoverCard` (via `RiderLink`, flag-gated, 50 filer).
**Håndrullet:** native `title=` på DOM-elementer (span 162, button 74, div 11, p 10, td 8, th 5 …): 286 tags i 124 filer (kun 14 med literal tekst, 272 dynamiske). Top: `pages/RaceDetailPage.jsx` 31, `AuctionsPage.jsx` 17, `DashboardPage.jsx` 17, `TeamPage.jsx` 16, `BoardPage.jsx` 15 (+ KitchenSink 38). `title={t(` 566 i 188 filer inkl. komponent-props (Section/Modal-titler), så ikke ren tooltip. 29 `group-hover:` (17 filer), 7 `onMouseEnter` (4 filer: `race/StageProfileGraph.jsx` ×4). `aria-label` 566/229.
**Vurdering:** 4 modeller: native title (forsinket, intet på touch), `Tooltip`, hover-kort ved rytternavn, klik-popover.

### 2.15 Formularer

**Kanonisk:** `Field` (46 elementer/9 filer), `Input` (44/20), `Select` (97/49), `Textarea` (17/12), `Checkbox` (19/12), `Toggle` (15/9), `Radio`, `AmountInput` (6), `fieldStyles.js`.
**Håndrullet:** rå `<input>` 128/53 filer (tekst-lignende 91/48; checkbox 44/26; range 7/6; radio 4; date 6; number 30; kun ~14 bruger `fieldStyles`-helper, ellers egne klasser). Rå `<select>` 61/29 filer (47 egen klasse). Rå `<textarea>` 3 (`NpsPrompt.jsx:150`, `FounderSupporterWaitlistForm.jsx:345,358`). Rå `<label>` 177/57 filer (`EconomyAdminSection` 27, `RiderFilters` 12, `FounderSupporterWaitlistForm` 10, `AdminEconomyTab` 10). Validering: `aria-invalid` 17/11 filer (`BuyerCard8016.tsx` 3, `FounderSupporterWaitlistForm` 3, `FatigueRulePanel` 2, `TransfersPage` 2); fejltekst er rå `<p text-cz-danger text-xs>` (12 steder i `FeedbackModal`).
**Vurdering:** 3 modeller: Field+Input (label over, hjælp-/fejltekst), rå inputs i inline-rækker (admin/filter), waitlist-/landing-form-stil.

### 2.16 Border-radius, skygge, ramper (token-niveau)

Radius (ikke-ui): `rounded-cz` (5px) 1.206 forekomster/298 filer; `rounded-cz-pill` 93/48; `rounded-full` 188/89 (dels runde prikker/avatarer, dels piller: 132 i kombination med px); bare `rounded` (4px) 95/37 (`admin/DeadlineReadinessSection` 14, `admin/RacePoolSection` 7, `RiderStatsPage` 6, `TeamPage` 6); `rounded-sm` (2px, ikke 5!) 20/11 (`racehub/SeasonView` 4, `StandingsPage` 4); arbitrære `rounded-[3px]` 14, `[2px]` 6, `[4px]` 3, `[5px]` 2, `[1px]`, `[1.5px]` = 27/18 filer; kantede sider `rounded-t/b/l/r*` 10/6; `rounded-2xl` 3 (no-op, genererer intet pga. token-lås: `SetupWizardModal.jsx`, `klub/ConfirmModal.jsx`, `racehub/RoleCard.jsx`); `rounded-none` 1; `rounded-md/lg/xl` 0. Distinkte radius-værdier i brug: 5px, 4px, 3px, 2px, 1.5px, 1px, pille/rund, 0 = 8. Typisk spiller ser kun 5px + pille; mikro-radier er næsten usynlige.
Skygge (ikke-ui, kode uden kommentarer): `shadow-overlay` 12 (sanktioneret), `shadow-2xl` 9, `shadow-lg` 6, `shadow-xl` 3, `shadow-xs` 1 = 19 ikke-sanktionerede (17 filer; `OnboardingTour.jsx` 2, `AcademyReleaseConfirmModal`, `BidConfirmModal`, `LoanConfirmModal`, `CookieBanner`, `OnboardingModal`, `DashboardCustomizeMenu`, `LanguageSwitcher.jsx:156`, `OverbidToast.jsx:24`, `admin/RacePointModelSection.jsx:315`, `RacePointsAdminSection.jsx:342`, `admin/AdminUsersTab.jsx:92`, `RiderPhysiologyTab.jsx:235`). Baseline (`anti-slop-baseline.json`): shadow 23, arrow 55, gradient 2, goldbtn 24. Ingen inline `boxShadow`, `drop-shadow`, `backdrop-blur`, gradient i JSX.
Ring: `ring-*` 31/19 filer. Venstre-bjælke `border-l-2/3/4` 11/7. Inline `style={{` 191/77 (mest SVG/diagram). Hex-farver i JSX: 12/3 filer (`LanguageSwitcherFlag.jsx` 10). Arbitrære `text-[Npx]`: 503/153 filer (13px ×231, 15px ×81, 13.5px ×65, 12.5px ×50, 12px ×20, 14px ×6 …) ved siden af skalaen `text-xs` 1.850, `text-sm` 991, `text-3xs` 721, `text-2xs` 712. `uppercase` 706/223 filer og `tracking-wide*` 629/212 (TASTE kræver sentence case; gated bag `sentence:`-variant/flag `sentence_case_8725`, så klasserne findes men tændes efter flag).

### 2.17 Emoji i UI

JSX/TSX (ekskl. kommentarer): 146 emoji-tegn i 12 filer, ALLE admin (`pages/admin/AdminSeasonTab.jsx` 36, `AdminSystemTab.jsx` 24, `AdminEconomyTab.jsx` 20, `EconomyAdminSection.jsx` 14, `SeasonCycleSection.jsx` 12, `AdminUsersTab.jsx` 12, `RacePoolSection.jsx` 10, `DeadlineReadinessSection.jsx` 8). Spillervendt JSX: 0. Spillervendt data: `data/patchNotes.js` 84 emoji-tegn. Lint-baseline: emoji 151 (src), 154 i alt inkl. locales. Pile som ikon: 53 unicode-pile i JSX uden for kommentarer (28 filer; 37 spillervendte i 22 filer; fx `App.jsx`, `Layout.jsx:467,1089-1090`, `RiderTrainingTab.jsx` ×4, `BoardPage.jsx` ×3); baseline `arrowglyph` 30 i src. `×` brugt som luk-ikon 14 spillervendte steder (`CookieBanner.jsx:85`, `OnboardingModal.jsx:41`, `PlannerSquad.jsx:178`, `FinaleView.tsx:330`, `RaceColumn.jsx` ×4).

### 2.18 Ikonbiblioteker

Ét eget bibliotek: `components/ui/icons/` (`IconBase.jsx` + `index.jsx`, 68 stroke-ikoner), 899 `<XxxIcon`-brug i 279 filer. Intet eksternt ikonbibliotek (ingen lucide/heroicons/react-icons i `package.json` eller `src`). Rå `<svg` uden for ui/icons: 70 i 46 filer, mest data-viz (etapeprofiler, diagrammer, `race/*`, `admin/*Chart*`, `planner/MasterCanvas`); ikonagtige rå svg: `MobileQuickNav.jsx` (5), `DashboardCustomizeMenu.jsx`, `DiscordJoinLink.jsx`, `LanguageSwitcherFlag.jsx`, `LeaderBadge.jsx`, `CountdownRing.jsx`, `PotentialeStars.jsx`. Landeflag: `components/Flag.jsx` (flag-icons CSS) + inline-SVG-flag til sprogvælgeren (`LanguageSwitcherFlag.jsx`). Bemærk at `FlagIcon` i ui/icons er et flag-glyf (nav-ikon), ikke landeflag.
Vurdering: ikoner er den mest konsistente flade (1 model).

### 2.19 Statuslinje: hvad ER konsistent

- Radius 5px, ingen gradient, ingen backdrop-blur, 0 emoji i spiller-JSX, ét ikonbibliotek, 1 skygge-token er stort set overholdt. De synlige afvigelser er knapper, badges, tomme/loading/fejl-linjer, tabeller og faner.

---

## 3) Sidebredde pr. side

Skabeloner (PAGE_TEMPLATES): T1 `max-w-4xl` (896px), T2 `max-w-[1600px]`, T3 `max-w-5xl` (hero + faner; 1600 når fanerne har tabeller). Shell (`components/Layout.jsx:1149-1151`): alle ruter UDEN for `WIDE_CONTENT_ROUTES` og `FULL_BLEED_PREFIXES` wrappes i `max-w-6xl` (1152px); wide-ruter får `max-w-full`; `/races/`, `/riders/`, `/teams/`, `/managers/`, `/staff/`, `/board/meeting` er full-bleed (siden ejer selv bredden). Kolonnen "Første rod-container" = første `className` med `mx-auto` + container-`max-w-*` (heuristik; kan misse en bredde sat i en underkomponent).

| Side (fil i `pages/`) | Rute | Forventet | Første rod-container (linje) | Afviger? |
|---|---|---|---|---|
| AcademyPage | /academy | T2 | 1600px (186, 196, 459) | nej |
| AuctionsPage | /auctions | T2 | 1600px (1484) | nej |
| AuctionHistoryPage | /auctions/history | T1 | 4xl (259) | nej |
| BoardPage (legacy) | /board | T1 | 4xl (2736, 2753) | nej |
| boardroom/BoardroomPage | /board | T1 | 4xl (152) | nej |
| annualMeeting/AnnualMeetingPage | /board/meeting | T1 | 896px arbitrær (136-169) | nej i værdi, men arbitrær klasse i stedet for `max-w-4xl` |
| DashboardPage | /dashboard | (ingen skabelon) | 5xl (342, 530) | JA: 5xl er T3-bredde uden hero |
| FinancePage | /finance | T1 | 3xl (512, loading/tom) + 4xl (551) | delvist: 3xl-grenen afviger |
| ForumPage / ForumPostPage | /forum, /forum/:id | T1 | 4xl (524 / 710) | nej |
| GraduationDayPage | (undervisning i /academy) | T1 | 4xl (152-189) | nej |
| HelpPage | /help | T1 | 4xl (935) | nej |
| KlubPage | /klub | T1 | 4xl (60, 120) | nej |
| ManagerProfilePage | /managers/:teamId | T3 | 5xl (195-399) | nej |
| NotificationsPage | /notifications | T1 | 4xl (764) | nej |
| PatchNotesPage | /patch-notes | T1 | 4xl (164-377) | nej |
| PlanningHubPage | /planning | T2 | 1600px (133) | nej |
| PlanningWorkbenchPage | /planning/workbench | T2 | 1600px (946) | JA (effektivt): ruten er IKKE i `WIDE_CONTENT_ROUTES` (exact match på `/planning`), så shellen kapper ved `max-w-6xl` før 1600 nås (kodelæsning, ikke runtime-målt) |
| ProUpgradePage | /pro | T1 | 4xl (150) | nej |
| ProfilePage | /profile | T1 | ingen egen cap | JA: arver shellens `max-w-6xl` (1152px) i stedet for 4xl |
| RaceCentrePage | /race-centre | T2 | 1600px (312) | nej |
| RaceDetailPage | /races/:id | T3 + wide | 5xl (1011, 1021) og 1600px (990) | nej (spec: 1600 med tabeller) |
| RaceHistoryPage | /race-archive/:slug | T1 | 4xl (143) | nej |
| RacePointsPage | undervisning i /resultater | T1/T2 | 4xl (109, 126) | JA: 4xl inde i en T2-hub |
| RankingsHubPage | /standings | T2 | 1600px (41) | nej |
| ResultaterPage | /resultater | T2 | 1600px (399, 421) | nej |
| RiderComparePage | /compare | T1 | 4xl (240, 254) | nej |
| RiderStatsPage | /riders/:id | T3 | 5xl (1858, 2039, 2213) + 4xl (1869) | delvist: 4xl-grenen (loading/tom) |
| RidersPage | /riders | T2 | 1600px (732) | nej |
| RoadmapPage | /roadmap | T1 | 4xl (390) | nej |
| RulesPage | /rules | T1 | 4xl (107) | nej |
| ScoutingCentralPage | /scouting | T1 | 4xl (495-514) | nej |
| SeasonEndPage | /seasons | T1 | 4xl (704, 715) | nej |
| SeasonFinanceReport | /seasons/:id/finance/:teamId | T1 | 5xl (13) | JA |
| SeasonPlannerPage | (ingen Route fundet i App.jsx) | - | 6xl (233-268) | JA (6xl, sandsynligvis død/legacy) |
| SponsorsPage | /sponsors | T1 | 4xl (281) | nej |
| SquadPage | /squads/:squad | T2 | 1600px (97) | nej |
| StaffProfilePage | /staff/:id | T3 | 5xl (50, 111) | nej |
| StrategyPage | (hub-fane) | T1 | 4xl (113-187) | nej |
| SurveyPage | /survey/:slug | T1 | 4xl (380-424) | nej |
| TeamPage | /team | T2 | 1600px (1294) | nej |
| TeamProfilePage | /teams/:id | T3 | 5xl (229-416) | nej |
| TrainingPage | /training | T2 | 1600px (2572, 2580) | nej |
| TransfersPage | /transfers | T2 | 1600px (1708); indre 3xl (1699) og 4xl (1703) til kort | nej (indre kort smallere, bevidst) |
| WatchlistPage | /watchlist | T2 | 1600px (441) | nej |
| YouthRacesPage | /youth-races | T2 | 1600px (77) | JA (effektivt): ruten er ikke i `WIDE_CONTENT_ROUTES` (kun `/squads/*`), kapper ved 6xl |
| admin/AdminLayout + 7 tabs | /admin/* | T2 | `max-w-6xl` (AdminLayout:42); tabs har ingen egen cap | JA: 1152px for datatunge admintabeller |
| AdminFairplayPage, AdminGrowthPage, AdminValueTransitionPage, AdminValuePreviewPage, AdminSurveyResultsPage | /admin/fairplay, /admin/growth, … | T2 | 1600px | JA (effektivt, samme som YouthRaces): `/admin/*` ikke i WIDE-listen → shell 6xl |
| LoginPage, ResetPasswordPage | /login, /reset-password | (auth) | ingen rod-cap (egen centrering) | n/a |
| LandingPage | / | (marketing) | 6xl (155-265) + 2xl hero | n/a |
| FounderSupporterPage | /founder-supporter | (marketing) | 6xl, 4xl, 3xl, 2xl | n/a |
| PrivacyPolicyPage, TermsPage(En) | /privatlivspolitik … | (legal) | 3xl | n/a |
| KitchenSinkPage, SeasonExperiencePreviewPage | /ui … | (dev) | 5xl | n/a |

Opsummering: T1 4xl: ca. 23 sider (alle følger). T2 1600: 14 sider + 5 admin-sider erklærer 1600, men 8 af dem (PlanningWorkbench, YouthRaces, 5 admin-sider, admin-tabs) rammes af shellens 6xl-cap fordi ruten ikke er i `WIDE_CONTENT_ROUTES` (til verifikation i browser). T3 5xl: 4 profil-sider + RaceDetail følger. Reelle afvigere: DashboardPage (5xl), SeasonFinanceReport (5xl), ProfilePage (6xl via shell), FinancePage (3xl-gren), RacePointsPage (4xl i T2), AnnualMeeting (896px arbitrær), SeasonPlannerPage (6xl, legacy). Hyppigheder af `max-w-*` i pages/: 4xl 62, `[1600px]` 31, 5xl 28, 6xl 16, 3xl 15.
`max-w-6xl` bruges som container på 7 filer (Landing 7, Layout 6, SeasonPlanner 4, FounderSupporter 2, Resultater 1, AdminLayout 1, Boardroom 1).

---

## 4) Metode (genskabelighed)

Alle kommandoer køres i `frontend/src` fra worktree-roden. Ripgrep findes ikke på maskinen, så jeg brugte `git ls-files` + Node-scripts (scratchpad: `C:\Users\Nicolai\AppData\Local\Temp\claude\s\158938464160\scratchpad\`). Genskab ved at køre samme regex pr. fil.

1. **Filmængde:** `git ls-files .` filtreret til `\.(jsx|tsx|js|ts)$`, minus `\.test\.`, `__fixtures__`, `.d.ts` → 1.164 (`all.txt`); kun jsx/tsx → 557 (`jsx.txt`); minus `components/ui/` → 511 (`jsx_nonui.txt`); pages-undermængde 97; sidefiler (`pages/*Page|Report.*`) 71. "Spiller-flader" = `jsx_nonui` minus filnavne der matcher `[Aa]dmin|KitchenSink|Preview` (460 filer).
2. **Importer-tællinger** (`imports2.mjs`): parser `import … from "…"` med regex `import\s+([^;]*?)\s+from\s+["']([^"']+)["']`, opløser relative stier mod `components/ui/`, slår default- og navngivne imports sammen pr. komponentnavn og tæller unikke filer (ekskl. ui-filer selv). `union.mjs` tæller filer med ≥1 ui-komponent (260/511; pages 85/97).
3. **Tag-parsing** (`tags.mjs`): hver `<tag …>` udtrækkes inkl. flerlinjede attributter (balancerer `{}`, strenge, backticks) og `className` klassificeres (string/template/expr). Brugt til: knapper (`btn.mjs`, `btn2.mjs`, `cls.mjs`), kort (`cards2.mjs`, `tagstats.mjs cards`), badges (`tagstats.mjs badges`: tag `span|div|a|Link|p|li` med `px-(0.5|1|1.5|2|2.5)` + `text-(3xs|2xs|xs)` + `rounded` + `bg-|border`, uden `flex-1|w-full|grid|cursor-pointer`), modaler (`fixed inset-0`), skifte-knapper (`onClick=…set[A-Z]…(` + aktiv-ternary/`aria-selected|pressed`), inputs (`input|select|textarea`), tabeller (`table`, `th`), native `title=` på 30 DOM-tags.
4. **Linje-regex-scanner** (`scan.mjs`, regex-sæt i `p_*.json`) på `jsx_nonui`: fx `<table\b`, `<thead\b`, `<Table\b`, `<DataTable\b`, `role="tablist"`, `animate-spin`, `\banimate-pulse\b`, `text-cz-danger`, `bg-cz-danger-bg`, `tabular-nums`, `font-mono`, `font-data`, `toLocaleString\(`, `Intl\.NumberFormat`, `\bformatCz\(`, `\bformatNumber\(`, `<RiderLink\b`, `<Flag\b`, `fixed inset-0`, `role="(dialog|alertdialog)"`, `createPortal`, `\brounded-(cz|cz-pill|full|sm|md|lg|xl|2xl|none)\b`, `(^|[" \`'{])rounded([" \`'}]|$)` (bar 4px), `rounded-\[[^\]]+\]`, `shadow-*` m.fl. Hver regex tæller forekomster (n) og unikke filer; ét match pr. forekomst, flere pr. linje tæller flere.
5. **Betingede tilstande** (`cond.mjs`, `cond2.mjs`): regex over hele filen for `loading|isLoading|fetching|pending … (return|?|&&) <Tag`, tilsvarende for `error`/`…Error` og `.length === 0|!x.length`; første JSX-tag efter betingelsen tælles. Giver tal pr. rå `<div>/<p>` vs `PageLoader/ErrorState/EmptyState`. Undervurderer stil med flerlinjede betingelser, overvurderer ved ternaries med anden betydning.
6. **Emoji/pile** (`emoji.mjs`): `\p{Extended_Pictographic}` (u-flag), pile `[\u2190-\u2195\u21A9\u21AA\u2039\u203A\u00AB\u00BB]`; kommentarlinjer (`//`, `*`, `/*`, `{/*`) og halehale-`//` fjernet; admin = filsti matcher `admin|Admin`.
7. **Sidebredde** (`width.mjs`, `width2.mjs`): pr. sidefil første linje (ikke-kommentar) med `mx-auto` og `max-w-(2xl|3xl|4xl|5xl|6xl|7xl|prose|none|[896|…|1600px])`; rute→side fra `App.jsx` `<Route>`; shell-regler fra `Layout.jsx:100,113,1149-1151`. Sidehoved-tal fra `pagehdr.mjs` (`<PageHeader`, `<h1`, `<PageLoader`, `<EmptyState`, `<ErrorState`, `<Skeleton*`, `<Tabs`, `<button`, `<Button` pr. sidefil).
8. **Baselines:** `scripts/ui-slop-baseline.json` og `anti-slop-baseline.json` summeret (emoji 151/154, arrowglyph 30/81, shadow 23, arrow 55, gradient 2, goldbtn 24).

**Forbehold:** (a) Gruppering af knapper/badges er heuristisk (klasse-nøgleord), en knap tælles kun i første matchende gruppe. (b) Ternary-klasser og klasser bygget i variabler (`const x = "…"`) fanges delvist; tal er derfor nedre grænser for håndrullet. (c) `KitchenSinkPage` er med i totalerne. (d) Sidebredde-fundene om shell-cap (PlanningWorkbench, YouthRaces, admin) er udledt af kodelæsning, ikke målt i browser. (e) "Mentale modeller" er et skøn, ikke en måling. (f) Intet er læst fra runtime/analytics.
