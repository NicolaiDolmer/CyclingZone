# Postmortem · 2026-12-27 · Nye talenter var ikke altid bedst til deres type

## Hvad skete der?
Nogle nye talenter i akademiet havde typens vigtigste evne i bund, eller en helt anden evne som den højeste (#9868). Det blev først set på de nye juniorer uden hold (#9835).

## Root cause
En svag ung rytter starter under skalaens bund. Typens tillæg kunne ikke altid løfte den vigtigste evne fri, og ingen prøve holdt den færdige rytter op mod typen. Reglen blev i første omgang kun rettet for det ene kuld, der blev kigget på.

## Fix
`backend/lib/bornToType9868.ts`: passer fødslen ikke til typen, vælges det fødselstal, der giver den rytter, som ligner mest. Akademiet og juniorerne uden hold bruger nu samme fil.

## Forhindret-fremover
`bornToType9868.test.ts` prøver alle otte typer i flere aldre og med flere potentialer, og hele kuld fra generatoren.

## Læring
Findes en fejl i en fælles beregning, så ret den for alle, der bruger beregningen, eller opret sagen samme dag. En prøve skal se på den færdige rytter og ikke kun på de enkelte trin.
