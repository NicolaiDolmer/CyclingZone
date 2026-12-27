# Postmortem · 2026-12-25 · Registerkontrollen var rød hver nat på en kontakt, der var i orden

## Hvad skete der?
"Feature registry production contacts" var rød hver nat fra 19. december. Årsagen var én sund kontakt. I samme periode kom og gik rigtige afvigelser under den samme røde status, og én havde kontrollen slet ikke vist.

## Root cause
- `bought_keeps_knowledge_8024` er gemt som objekt (`mode` og `from`). Kontrollen kendte kun tekst og ja/nej.
- Omvendt gav en post med feltet `flag` og en ulæselig værdi OK, hvis posten ikke var live. `season_injury_reset_mode` står på `clear` i driften, men som "building" i registret, og det blev aldrig meldt.

## Fix
`scripts/check-feature-registry-prod.mjs`: to nøgler har deres eget format (`OWN_FORMATS`). Alle andre nøgler i de formater fejler stadig, og en ulæselig værdi fejler nu uanset postens tilstand.

## Forhindret-fremover
Prøverne holder kontrollens læsning op mod spillets egen læser, og workflowet kører, når læserne ændres.

## Læring
- En kontrol, der er rød af en kendt grund, er slukket i praksis. Ret grunden samme uge.
- Udvid et format for den ene nøgle, der bruger det, ikke for alle. Første udkast godtog objekter overalt og ville have kaldt kontakter tændt, som spillet læser som slukket. Det fandt en uafhængig læser ved at køre gammel og ny udgave mod de samme værdier.
