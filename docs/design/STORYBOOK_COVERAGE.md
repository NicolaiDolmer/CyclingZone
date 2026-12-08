# Storybook-dækning

Kataloget bruger samme CSS og komponenter som appen og faste, fiktive testdata med appens felter. Se [TASTE](TASTE.md), [DESIGN_SYSTEM §4–9](DESIGN_SYSTEM.md) og [#9080](https://github.com/NicolaiDolmer/CyclingZone/issues/9080).

| Sektion i /ui | Storybook |
| --- | --- |
| Buttons | Button |
| Status (broadcast), Category tags, Chip | Badge og Surfaces / Badges |
| Stat colours | Surfaces / Badges (AbilityValue) |
| Cards, Dividers & links, Avatar | Surfaces / Cards |
| Page primitives | Templates / T1, T2 og T3, hver med indhold, loading, tom og fejl |
| Icon set | Surfaces / Icon Set |
| Form fields, Choices | Controls / Form Fields og Choices |
| Table | Table / Riders, Dense, Empty, Cells og Sortable Header |
| States | Surfaces / Loading, Empty And Error og Templates |
| Progress | Surfaces / Progress |
| Tabs | Controls / Navigation |
| Tooltip | Controls / Tooltip Positions og Wireframes / Tooltip |
| Toast | Surfaces / Toasts |
| Dialog, Dropdown menu | Controls / Dialog og Default Menu |

Controls / Rider Hover Card viser det eksisterende rytterkort på desktop og mobil. Controls / Mobile Navigation viser den fælles bundnavigation ved mobilbredde. RiderNameCell har særskilte stories for lange navne, trøjer og talentmærker. Forslagene til tooltip (#9064) og træthedscirkel (#8325) har hver en før- og en efter-story. Tooltip-før viser en native `title`, som ikke åbner en forklaring ved tryk på telefonen. Træthedscirklen bruger de godkendte grønne, gule og røde visningszoner med tallet i midten. Zonegrænserne ligger i katalogets `fatigueTokens.ts`, som bruger de eksisterende semantiske farvetokens i begge temaer. Playwright kontrollerer begge zoneskift, mindst 3:1 kontrast for ringen mod katalogets baggrund og mindre skrift til trecifrede tal. Den gule zone blander palettens chart-amber med temaets warning-token. [Ejervalg 8/12](https://github.com/NicolaiDolmer/CyclingZone/pull/9311#issuecomment-7518592440). Ejeren ser begge størrelser, før en separat PR eventuelt bruger forslagene på en side. I opfølgningen til #9311 under #9253 bygges appens `FatigueCircle` med de samme zone- og farvetokens. Flyt tokens til et fælles modul, og lad Storybook-storyen vise appens komponent. Udfasning af /ui følges separat på #9065.

## Lokal kontrol

Fra repo-roden kører følgende med repoets verify-lock.

```powershell
pwsh -File scripts/verify-lock.ps1 -Max 2 -- npm --prefix frontend run build-storybook
Set-Location frontend
pwsh -File ../scripts/verify-lock.ps1 -Max 2 -- npm exec -- playwright test -c playwright.storybook.config.ts
```

Storybook Visual sammenligner pixels i det låste Playwright-image, som kører i GitHub Actions. Playwright bruger 1440 × 900 på desktop og 390 × 844 i begge mobilprojekter, i lyst og mørkt tema. Lokal kørsel uden imaget gemmer billeder og kører axe. Den almindelige kørsel sammenligner de committede baselines med den aftalte pixeltolerance. Afvigelser og manglende baselines giver billeder til review i Actions-artifaktet. A11y-, interaktions- og renderfejl gør stadig tjekket rødt.

Ved en tilsigtet visuel ændring kan `storybook snapshots` på en PR starte en gennemgang i samme Linux-image, også på en kladde. Label-kørslen sammenligner uden pixeltolerance og viser før, efter og diff direkte i PR-kommentarerne. Nye stories har kun et efter-billede. Efter menneskelig godkendelse kopieres de valgte `after.png` fra artefaktet til den tilsvarende fil `frontend/tests/storybook/snapshots/<browser>/<story>-<tema>.png` og committes på PR-branchen. Workflowet publicerer reviewbillederne på en separat billedbranch og lader PR-branchens indhold stå, mens billederne gennemgås.

## Vercel-preview

Katalogets statiske mappe er `frontend/storybook-static`. Brug et separat preview-projekt med `frontend` som rod, `npm run build-storybook` som build-kommando og `storybook-static` som output. Preview-udgivelsen kræver ejerens deploy-go.
