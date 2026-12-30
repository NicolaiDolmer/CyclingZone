# Postmortem · 2026-12-24 · To grønne PR'er gav en rød prøve på main

## Hvad skete der?
En prøve i løbsfilmen fejlede på main, efter at #9850 og #9828 var merget. Spillerne mærkede intet.

## Root cause
#9850 lod samme grund stå én gang i filmen. #9828 havde en ny prøve, der talte to. #9828's kontroller kørte, før #9850 var på main, og de to filer stødte ikke sammen i git. Togets kontrol af merge-resultatet kører de hurtige faste tjek, ikke filmens prøver.

## Fix
Prøven forventer nu én grund, som filmen viser på main.

## Forhindret-fremover
Når to PR'er rører samme skærm, skal den sidste have main flettet ind og sine egne prøver kørt igen, før den går med i toget. Sessionen, der styrer merges, beder om det for hvert par i samme mappe.

## Læring
Grønne kontroller gælder kun den main, de kørte på. "Ingen konflikt" betyder ikke, at prøverne stadig passer sammen.
