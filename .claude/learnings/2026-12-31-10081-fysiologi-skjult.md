# Fysiologi-fanen viste tal, der ikke fulgte rytteren (#10081)

**Symptom:** Fanen manglede sammenligning i division 4. Da ejeren spurgte, om fanen overhovedet var rigtig, viste det sig, at tallene bag den var forkerte.

**Årsag:** Watt-profilen skrives, når rytteren skabes, og ingen rutine opdaterer den ved træning. Løbene regner ud fra evnerne.

**Rettelse:** Fanen og boksen på oversigten er skjult, og siden henter ikke tallene. Data, komponenter og rute er bevaret til et nyt design.

**Læring:** Tjek, om et tal er rigtigt og bruges til noget, før visningen af det rettes.
