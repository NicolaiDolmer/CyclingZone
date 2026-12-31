# Sammenligning med i dag: fast tjek ved hver ændring af UI og UX

**Ejer 23/12-2026, ordret:** "du bygger ting, som vi bagefter ikke synes er tilfredstillende, den slags tjek, som du lige har lavet, den skal du sørge for at lave lignende på, hver gang vi opdatere ui, ændre ux osv. Eller nygger nyt"

**Hvorfor:** 23/12 var ni nye tabeller godkendt på billeder. En læsning af koden fandt bagefter tolv steder, hvor de var dårligere end i dag. Billeder viser det, bygherren tænkte på. De viser ikke det, der er forsvundet.

## Hvornår

1. **Før tegningen vises:** lav listen over alt, siden viser og kan i dag, og skriv, hvor hvert punkt ender.
2. **Før ejeren får et billede eller et spørgsmål om at merge:** kør sammenligningen på den færdige kode.
3. **Efter en rettelse, der ændrer udseende eller brug:** kør den igen på det, der er ændret.

4. **Før noget tændes:** kør den med kontakten tændt. En ændring bag en slukket kontakt er usynlig, når den merges, men ikke når den tændes. PR-teksten skal derfor have linjen, også når UI-beviset er "ingen synlig ændring, før kontakten tændes".

Bygges noget helt nyt, sammenlignes det med de sider i spillet, der ligner mest, og med det sted, hvor spilleren løser opgaven i dag.

## Hvordan

- Den, der har bygget, må ikke selv være den eneste læser. En uafhængig læser finder forskellene, og en anden prøver at afvise hvert fund i koden.
- Claude: `Workflow({ scriptPath: ".claude/workflows/ui-compare.js", args: { checkout, items, before, after, approved, pictures } })`. Den læser kun.
- Codex eller uden workflow: én læsende agent pr. område og én, der efterprøver, med listen herunder.
- Et fund fra koden måles i browseren, før det rettes.

## Punkterne

På computer (1440 og 1920), ved smalle vinduer (641-1100) og på telefon (390):

1. **Indhold:** hver kolonne, hvert tal og hver tekst. Ryttertype, rolle, mærker for skade og status, flag.
2. **Handlinger:** knapper, links, menuer og klik på rækken. Kan det vigtigste ses, mens man handler (fx pris og tid, når man byder)?
3. **Find og sortér:** sortering, retning ved første klik, filtre, søgning, gemte valg.
4. **Læsbarhed:** skriftstørrelse, afkortet tekst, luft, kontrast. Lille skrift kun, hvor pladsen kræver det.
5. **Forklaringer:** hjælpebobler, overskrifter og forklaring af farver. Passer de stadig med det viste?
6. **Tilstande:** henter, tom, fejl, slukket knap, mange rækker, lange navne.
7. **Betjening:** tastatur, skærmlæser, tryk på tablet, fokus efter et valg.
8. **Bevægelse på siden:** hopper bredde eller indhold ved faneskift og indlæsning?
9. **Sprog:** da, en, es, fr, nl.

10. **Designregler:** [TASTE](TASTE.md) §4 (ja/nej-listen), [mobilstandarden](MOBILE_TASTE.md), [skabelonerne](PAGE_TEMPLATES.md) og for tabeller [tabelstandarden](TABLE_STANDARD.md). Mangler TASTE en regel, foreslås den til ejeren (P24).
11. **Moderne praksis:** slå brugsmønstret op i Modern Web Guidance, og skriv, hvilke vejledninger der blev brugt. Kunne det ikke slås op, står det der.
12. **Oplevelsen:** hvad er klart bedre, hvad er kun det samme, og hvad mangler, før det slår de bedste spil i genren?

**Ejer 28/12-2026, ordret:** "Følger dette taste, modern web guidance mv også? Er det bedre end tidligere funktioner på alle punkter eller det samme? Bliver denne dårligere på nogen punkter? KAn du sørge for, at disse tjek altid sker? Er det en 10x bedre oplevlese end tidligere?"

## Resultatet

- **Dårligere eller mangler:** rettes, før ejeren ser det. Undtagelsen er noget, han selv har sagt ja til, med hans ordlyd.
- **Fandtes heller ikke før:** samles som idéer. De stoppes ikke for, men nævnes.
- **Go-kortet** svarer altid på ejerens fire spørgsmål: Følger det reglerne? Er det bedre eller det samme på alle punkter? Er noget dårligere? Er det klart bedre for spilleren, og hvad mangler? Svaret er ærligt, også når det er "nej, ikke endnu".
- **PR-teksten** har én linje, som `scripts/check-pr-delivery.mjs` kræver ved synlige UI-ændringer:

```
Sammenlignet med i dag: computer og telefon, af uafhængig læser. Dårligere: ingen.
Sammenlignet med i dag: computer og telefon, af uafhængig læser. Dårligere: <hvad>, ejer-ja "<ordlyd>".
Sammenlignet med i dag: nyt, holdt op mod <side i spillet>, computer og telefon. Dårligere: ingen.
```
