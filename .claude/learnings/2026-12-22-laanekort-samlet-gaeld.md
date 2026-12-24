# Lånekortet viste kun det nye lån som samlet gæld (#1012)

`max_total_debt` fra `GET /api/finance/loans` lyder som holdets samlede gæld,
men er kun det nye lån med gebyr. Økonomi-siden viste feltet direkte i teksten
om, hvor stor gælden bliver. Tallet var derfor for lavt for hold med gæld siden
#1255 (10/6). Lånegrænsen regnede hele tiden rigtigt.

Prøvedata havde 0 i gæld. Der er de to tal ens, så ingen prøve kunne fange fejlen.

- Prøv en sum med alle led over 0. Et led på 0 skjuler, at det mangler.
- Slå feltets beregning op, før det sættes ind i en tekst. Navnet er ikke nok.
