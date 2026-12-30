# Op og Ned i Holdstyrke, og hold uden gruppe i Tophold (#9958)

- **Hvad:** Stilling viste op- og nedrykning, også når listen var sorteret efter holdstyrke. Tophold viste hold uden gruppe i alle divisioner.
- **Årsag:** Navnecellen og rækkefarven deles af begge visninger, og kun førermærket spurgte, hvilken visning der var valgt. Det fælles gruppefilter lader rækker uden gruppe passere, fordi det er rigtigt for fælles løb, men ikke for hold.
- **Rettelse:** Mærker og farver har samme betingelse. Tophold kræver en gruppe, når en division er valgt.
- **Læring:** Prøv altid tabeller med den kontakt tændt, som spillerne har. Første rettelse var grøn, men rækkefarven var stadig forkert.
