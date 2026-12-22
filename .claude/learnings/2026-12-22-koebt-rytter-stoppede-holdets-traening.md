# Én tilkøbt rytter stoppede hele holdets træning (#9700)

**Symptom:** Træningsafslutningen fejlede for nogle nye hold fra 21/12 og blev ved. Kun løbsdag 5 og de kørte løb gav træning.

**Rodårsag:** En kvittering har nøglen (rytter, sæson, løbsdag). En pulje oprettet midt i sæsonen tæller løbsdage fra 0, så en rytter fra en anden pulje havde allerede brugt de samme numre. Tjekket af én rytter kastede en fejl, som stoppede hele holdet.

**Hvorfor vi ikke så det:** Listen over kendte fejl ligger i hukommelsen og nulstilles ved hver udgivelse. Den samme fejl blev derfor meldt som en ny advarsel hver gang og aldrig som en gentaget fejl (#9626).

**Rettelse:** Rytteren sættes i karantæne på datoen med bevis, og resten af holdet gøres færdigt.

**Forebyggelse:**
- Prøve med den ægte motor og de ægte migrationer, også fra en halvfærdig dato.
- Data om én rytter må aldrig kunne stoppe et helt hold.
- Regel for læsning af advarsler: samme antal og samme tekst på flere udgivelser i træk er en vedvarende fejl.
