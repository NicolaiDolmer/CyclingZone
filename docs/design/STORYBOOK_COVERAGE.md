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

Controls / Rider Hover Card viser det eksisterende rytterkort på desktop og mobil. Controls / Mobile Navigation viser den fælles bundnavigation ved mobilbredde. RiderNameCell har særskilte stories for lange navne, trøjer og talentmærker. Forslagene til tooltip (#9064) og træthedscirkel (#8325) har hver en før- og en efter-story. Ejeren ser begge størrelser, før en separat PR eventuelt bruger forslagene på en side. Udfasning af /ui følges separat på #9065.

## Lokal kontrol

Fra repo-roden kører følgende med repoets verify-lock.

```powershell
pwsh -File scripts/verify-lock.ps1 -Max 2 -- npm --prefix frontend run build-storybook
Set-Location frontend
pwsh -File ../scripts/verify-lock.ps1 -Max 2 -- npm exec -- playwright test -c playwright.storybook.config.ts
```

Storybook Visual sammenligner pixels i det låste Playwright-image, som kører i GitHub Actions. Playwright bruger 1440 × 900 på desktop og 390 × 844 i begge mobilprojekter, i lyst og mørkt tema. Lokal kørsel uden imaget gemmer billeder og kører axe. Brug PR-labelen `storybook snapshots` til selv at starte en baselinekørsel på en kladde. Nye stories får baselines i Actions-artifaktet. Gennemgå billederne og commit dem som en del af PR'en. Ved en tilsigtet ændring af en eksisterende story kan den specifikke baseline fornys med `--update-snapshots=changed` i samme image.

## Vercel-preview

Katalogets statiske mappe er `frontend/storybook-static`. Brug et separat preview-projekt med `frontend` som rod, `npm run build-storybook` som build-kommando og `storybook-static` som output. Preview-udgivelsen kræver ejerens deploy-go.
