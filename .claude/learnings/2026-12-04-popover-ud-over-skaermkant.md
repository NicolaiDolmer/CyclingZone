# Postmortem · 2026-12-04 · Pop-ups gik ud over skærmkanten på telefon (#9159)

## Hvad skete der?
Ejeren så på sin Android-telefon (4/12), at "Vis stats"-panelet i Rytterdatabasen lå ca. 130 px ude over
skærmens venstre kant, så halvdelen af evne-knapperne ikke kunne ses eller trykkes på. Ejerens krav: siden skal
selv opdage kanten.

## Root cause
Ankrede paneler blev placeret med rene CSS-klasser (`absolute right-0 mt-2`). `right-0` flugter panelets højre
kant med knappen. På telefon står "Vis stats"-knappen i venstre side af sidehovedet (sidehovedets handlinger
ombrydes under titlen, og #8280 beholdt knappen der), så det 288 px brede panel startede på ca. -130 px. `max-w-[calc(100vw-2rem)]` begrænser kun bredden, ikke placeringen. Tooltips
havde fået en kollisionsregel i #6728, men den blev aldrig gjort fælles, så 11 andre popovers og menuer
(Dropdown, StatsToggle, rækkemenuer i træning, taktik, løbsplan og race hub) havde ingen.

## Fix
- `frontend/src/components/ui/overlayPlacement.ts`: én fælles regel (EDGE 8 px). Passer panelet ikke, spejles det
  om ankeret (flip-inline), og ellers klemmes det ind. `tooltipPlacement.ts` bruger nu samme EDGE/GAP/clamp.
- `frontend/src/components/ui/AnchoredPanel.jsx`: `useViewportFit` + drop-in `<AnchoredPanel>`, som måler det
  åbne panel og skubber det med CSS `translate`. Brugt alle 11 steder.
- CSS anchor positioning (`position-try-fallbacks`) blev fravalgt: kun "Limited availability" (Chrome 157+,
  ingen Firefox), så den ville ikke hjælpe ejerens telefon i dag.

## Forhindret-fremover
- `frontend/tests/e2e/9159-popover-viewport.spec.ts` åbner panelerne ved 360 og 390 px i alle tre projekter og
  kræver, at bounding box ligger mindst 8 px inde og at siden ikke kan swipes sidelæns.
- `overlayPlacement.test.ts` kræver, at alle kendte ankrede paneler bruger `<AnchoredPanel>`.

## Læring
En kollisionsregel, der kun findes i én komponent, beskytter kun den komponent. Når et overlay-mønster rettes,
skal reglen ligge i det fælles kit og alle eksisterende kopier flyttes over i samme PR. Et panel, der flugter
med en knap, er kun sikkert, så længe knappen ikke flytter sig: layout-ændringer (som #8280) skal testes med
panelerne åbne på 360 px.
