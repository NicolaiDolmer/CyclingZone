# Postmortem · 2026-12-23 · Ét kald i sæsonskiftet tog 45 af 60 sekunder

## Hvad skete der?
Generalprøven (K1) gennemførte skiftet, men ét databasekald tog 43-45 sekunder. Grænsen er 60. Uden den nye sæsons kalender (G5) var intet kald over 15 sekunder.

## Root cause
Når et computerhold lukkes, spørger flere funktioner, om holdet eller dets ryttere er tilmeldt et løb: `e.team_id = X OR e.rider_id IN (SELECT ...)`. PostgreSQL kan ikke bruge indeks til den form og læser hele `race_entries`. `consolidate_signup_overflow` lukker alle hold i de ekstra tilmeldingsgrupper i ét kald. Det er den mest sandsynlige årsag; en ny K1 med ændringen skal bekræfte den.

## Fix
`database/2026-12-23-9302-ai-retirement-entry-lookup.sql`: samme spørgsmål som `= ANY(ARRAY(SELECT ...))`, og de tre rene ja/nej-spørgsmål tæller i stedet for `EXISTS`.

## Forhindret-fremover
`backend/lib/aiRetirementEntryLookup9302.pglite.test.ts` tæller fulde læsninger af `race_entries` (0) og sammenligner hele slutresultatet med de gamle funktioner. Generalprøvens Q01/Q03 fanger kald over 15 sekunder.

## Læring
En `OR` med en underforespørgsel slår indekset fra. `EXISTS` kan gøre det samme, selv når indekset kan bruges, fordi databasen regner med hurtigt at finde et ja. Mål antal læsninger, ikke kun svaret.
