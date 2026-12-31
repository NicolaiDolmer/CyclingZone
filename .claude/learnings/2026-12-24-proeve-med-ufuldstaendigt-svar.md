# Prøven trykkede, mens siden krympede (24/12)

**Hvad:** Taktik-prøven i `8419-planning-old-vs-new.spec.ts` fejlede 4-5 af 16 gange på mobile-webkit. Trykket ramte etape 1, men siden rullede 70 px, før fingeren blev sluppet.

**Rodårsag:** Det opdigtede `stage-roles`-svar manglede `enabled`. Panelet endte derfor som en kort tomtekst (206 til 90 px) og ikke som ryttertabellen (594 px), så siden blev kortere under trykket.

**Forebyggelse:** Et opdigtet svar skal have de felter, serveren altid sender. Vent på det indhold, der viser, at panelet er klar, før der trykkes, aldrig på et ur.
