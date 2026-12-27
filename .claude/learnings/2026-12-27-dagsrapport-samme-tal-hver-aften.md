# Postmortem · 2026-12-27 · Dagsrapporten viste samme varighed for træningen hver aften

## Hvad skete der?
"Hvad brænder" viste 14.425 s for aftentræningen hver aften fra 23/12. De rigtige tal fra kl. 24 var
3.58, 4.19, 4.36 og 7.40 minutter. Den sidste stigning kunne ikke ses i rapporten.

## Root cause
Rapporten brugte `training_date_work.updated_at` som sluttid. Den er stemplet med kørslens starttid
(00.00.25), ikke med tidspunktet, holdet blev færdigt. Starten stod fast på kl. 20, selv om træningen
siden 23/12 køres efter kl. 24. 20.00 til 00.00.25 er altid 14.425 s.

## Fix
- Start er kl. 24, når datoen afregnes ved midnat. Reglen hentes fra `backend/lib/trainingMidnight.js`,
  så rapport og afregning ikke kan være uenige.
- Slut er det seneste af `training_day_runs.created_at` og `training_rider_ticks.settled_at`. Findes en
  kørsel allerede (Træn nu, løbspas), får den ikke ny created_at, når natten afregner resten. Det gjaldt
  11-14 hold pr. nat 23/12-26/12, men ikke det sidste hold.

## Forhindret-fremover
Beregningen er en ren funktion, `trainingSettlementSeconds`, med prøver for datoer før og efter skiftet,
slukket kontakt, ingen kørsel og en ugyldig kontakt. SQL'en er kun prøvet mod prod (læsning).
Kendt grænse: ét forsinket hold kan stadig trække tallet op, for der måles til det sidste hold.

## Læring
Et tal, der er ens på sekundet hver dag, måler ikke det, det siger. Tjek, hvem der skriver et tidsstempel,
og hvornår, før det bruges som sluttid.
