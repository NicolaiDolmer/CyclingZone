# Postmortem · 2026-12-16 · S7's seniorkalender kunne ikke ramme målene

## Hvad skete der?
Tørkørslen af sæson 7's seniorkalender var rød på terræn, afslutninger og benchmark. Intet var skrevet, og ingen spiller så det. Et nyt træk af ruterne hjalp ikke, fordi fejlen lå før trækket.

## Root cause
Fem fejl, der hver for sig så tilfældige ud:
1. Løbene blev valgt efter en etiket (arketypen), ikke efter det terræn de kører på. Da løbstyper og faste ruter kom til, kom etiket og terræn ud af trit.
2. Grand Tours' afslutninger blev trukket frit. Tre løb er for få etaper til, at et frit træk rammer en fordeling.
3. Gen-trækket kendte kun nogle af kravene. Resten blev målt bagefter, så et skævt træk blev valgt, selv om det næste var fint.
4. Porten trak selv ruterne om med en anden model og dømte dermed andre ruter end dem, der skrives. Admin-knappen brugte et andet frø end værktøjet.
5. Prøvekørslen på de rigtige løb viste bagefter to mål én etape forbi (Division 1 flad, Division 3 kuperet). Terræn-kvoten sigtede efter 22 % flad og 35 % kuperet, præcis på kanten af kravet, og hverken kvoten, gen-trækket eller porten kendte det strenge krav pr. division. Alt var derfor grønt, selv om målet var brudt.

6. Kontrollen af planen 17/12 fandt ét endagsløb i Division 4 med sidste top 21 km før mål; reglen er højst 12. Undtagelsen for bjerg blev læst af stigningerne, så en klassiker med én stigning i kategori 1 blev regnet som bjerg. Ruten og porten delte samme opslag og var derfor enige i fejlen. Nu afgør etapens type undtagelsen, og testen har reglen skrevet ud for sig selv.

Oveni tabte højdeprofilen højdemeter på enkelte højbjergetaper uden plads mellem stigningerne.

## Fix
Alt gælder fra sæson 7 (PR #9432): terræntrin i udvælgelsen for Division 2-4, faste afslutningskvoter i Grand Tours, gen-træk der kræver alle mål, porten læser planens egne ruter, ét fast frø, og §6's strenge mål pr. division er et krav i kvoten, gen-trækket og porten. Reglerne står i `docs/CALENDAR_RULES.md` §2d, §5a2, §7c, §7g og §9.

## Forhindret-fremover
`s7CalendarTargets9431.test.js` kører hele kæden for 100 sæson-id'er og navngiver de løb, der må og ikke må flytte sig. Testkataloget får nu typer og faste ruter fra repoets seed-filer (`identityCatalogFixture.mjs`).

Da det strenge mål blev et krav, ville terræntrinnet først bytte et ekstra løb i Division 4, fordi det dømte ét tilfældigt træk af de frie etaper. Nu prøver det flere, før et løb byttes, og testen navngiver de aftalte bytter.

## Læring
En port skal måle det, der skrives, og et gen-træk skal kende alle de krav, porten bagefter dømmer efter. Et mål, der kun rapporteres, bliver ikke ramt; sigt aldrig efter kanten af et krav. Test robusthed på det, der faktisk varierer: her er det sæson-id'et, ikke frøet.
