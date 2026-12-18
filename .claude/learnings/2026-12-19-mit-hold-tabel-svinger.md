# Mit hold-tabellen svingede mellem klemt og fuld bredde (#9447)

**Dato:** 18.–19.12.2026 · **Område:** fælles tabel (`SummaryRow.tsx`) + Mit hold (`useRolesFit.ts`)

## Hvad skete der

Ejeren sendte 18/12 en video, hvor tabellen på Mit hold skiftede mange gange i sekundet. Den gik frem og tilbage mellem to udseender:

- **Klemt:** rækkerne på to linjer.
- **Fuld bredde:** knappen «Sælg / Auktion» klippet af.

Det skete uden noget input fra ejeren.

## Rodårsag

To målinger tilpassede den samme tabel hver for sig, og hver havde sin egen ResizeObserver:

- **`useRolesFit`** (Mit hold, #9492) sætter `data-roles`, `data-wrap` og `data-sums`.
- **`useFitInFrame`** (sumlinjen, #9447) sætter `data-fit` (wide/rows).

Begge begyndte forfra ved at nulstille deres eget svar og så måle tabellen. Den ene målte derfor midt i den andens nulstilling, så en ny bredde og satte et andet svar. Det gentog sig i ring.

`data-sums=split` ændrer sumlinjens bredde, og `data-fit=wide` ændrer tabellens bredde. Hver af dem påvirker altså netop det, den anden måler.

## Hvorfor blev det ikke fanget

- Chromium leverer ResizeObserver-svarene, så ringen næsten altid lander stille. Alle tre CI-projekter (Chromium og WebKit) var grønne.
- Firefox gør det ikke: prøven svinger dér ved 14 bredder på koden fra main.
- Prøverne målte kun faste bredder. Ingen prøve gik grænsen igennem, hvor tabellen skifter form, eller kom til samme bredde fra begge retninger.
- Fejlspor: browserpanelet i en session, der ikke vises, tegner ikke. Dér kører ResizeObserver aldrig, så de målinger, jeg tog i prod derfra, var ugyldige. Mål kun i et panel, der vises, eller i Playwright.

## Rettelse

`tableFit.ts` giver hver tabel én observer og ét gennemløb:

- Alle trin nulstilles (sidste først).
- Derefter beslutter trinene i fast rækkefølge: siden (Mit hold, `order 10`) før sumlinjen (`SUMMARY_FIT_ORDER = 100`).
- Størrelserne huskes først efter hele gennemløbet.

Svaret afhænger dermed kun af indhold og ramme, og gennemløbets egne ændringer starter aldrig et nyt. Udseendet og reglerne er uændrede.

## Forebyggelse

- **Ny prøve:** `#9447 Mit hold ved grænsebredden` i `tests/e2e/9447-team-page.spec.ts`. Den finder grænserne groft og går dem igennem pixel for pixel, fra bred og fra smal, og kræver ro og samme svar uanset retning. Den er rød i Firefox på main og grøn efter rettelsen.
- **Regel:** en ny måling, der sætter attributter på en tabel ud fra dens bredde, tilmelder sig `joinTableFit`. Den får aldrig sin egen ResizeObserver på samme tabel.
