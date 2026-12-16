# Postmortem · 2026-12-16 · S7's seniorkalender kunne ikke ramme målene

## Hvad skete der?
Tørkørslen af sæson 7's seniorkalender var rød på terræn, afslutninger og benchmark. Intet var skrevet, og ingen spiller så det. Et nyt træk af ruterne hjalp ikke, fordi fejlen lå før trækket.

## Root cause
Fire fejl, der hver for sig så tilfældige ud:
1. Løbene blev valgt efter en etiket (arketypen), ikke efter det terræn de kører på. Da løbstyper og faste ruter kom til, kom etiket og terræn ud af trit.
2. Grand Tours' afslutninger blev trukket frit. Tre løb er for få etaper til, at et frit træk rammer en fordeling.
3. Gen-trækket kendte kun nogle af kravene. Resten blev målt bagefter, så et skævt træk blev valgt, selv om det næste var fint.
4. Porten trak selv ruterne om med en anden model og dømte dermed andre ruter end dem, der skrives. Admin-knappen brugte et andet frø end værktøjet.

Oveni tabte højdeprofilen højdemeter på enkelte højbjergetaper uden plads mellem stigningerne.

## Fix
Alt gælder fra sæson 7 (PR #9432): terræntrin i udvælgelsen for Division 2-4, faste afslutningskvoter i Grand Tours, gen-træk der kræver alle mål, porten læser planens egne ruter, og ét fast frø. Reglerne står i `docs/CALENDAR_RULES.md` §2d, §5a2, §7c, §7g og §9.

## Forhindret-fremover
`s7CalendarTargets9431.test.js` kører hele kæden for 100 sæson-id'er og navngiver de løb, der må og ikke må flytte sig. Testkataloget får nu typer og faste ruter fra repoets seed-filer (`identityCatalogFixture.mjs`).

## Læring
En port skal måle det, der skrives, og et gen-træk skal kende alle de krav, porten bagefter dømmer efter. Test robusthed på det, der faktisk varierer: her er det sæson-id'et, ikke frøet.
