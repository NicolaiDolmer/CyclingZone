# Visningen skal bruge motorens eget regnestykke (#8966, PR #9526)

**Symptom:** en spiller så et meget lavt sponsorbeløb for næste sæson. Prognosen for sæson 2-5 viste et beløb, holdet ikke kunne få.

**Rodårsag:** prognosen og balancen efter skiftet havde deres egne udregninger ved siden af motorens. De blev ikke rettet, da motoren fik en ny sponsormodel, og balancen manglede flere poster, som motoren bogfører.

**Rettelse:** `backend/lib/seasonStartCash.ts` bruges nu af både `economyEngine` og visningen. Kan sponsoren ikke slås op, er svaret "kan ikke beregnes" og aldrig det gamle tal.

**Forebyggelse:** `seasonStartCashGolden.json` låser motorens bogføring, og en paritetsprøve kører samme prøvehold gennem motor og visning. Et nyt tal om fremtidig økonomi skal kalde motorens funktion, ikke en kopi.
