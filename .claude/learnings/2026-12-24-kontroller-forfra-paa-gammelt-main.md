# Kontroller startet forfra kørte stadig på det gamle main (24/12)

**Symptom:** efter rettelsen af en rød main (#9875) blev #9872 og #9666 sat til kladde og tilbage igen for at få grønne kontroller. De blev røde på den samme, allerede rettede prøve.

**Årsag:** GitHub prøver `refs/pull/<N>/merge`. Den blev ikke lavet om, bare fordi main flyttede sig, og kladde til/fra ændrede den heller ikke. Kontrollerne kørte derfor oven på det gamle main.

**Løsning:** to skridt. Luk og genåbn PR'en, så GitHub laver sammenlægningen på ny. De kontroller, som genåbningen starter, bruger stadig den gamle. Når `refs/pull/<N>/merge` peger på det nye main, startes kontrollerne med kladde til og fra. HEAD er den samme, så markørerne gælder stadig.

**Næste gang:** se efter, før der ventes en halv time: `git ls-remote origin refs/pull/<N>/merge`, og find den commits første forælder. Loggens linje "HEAD is now at ... into <sha>" viser, hvad der faktisk blev prøvet.

**Fire fælder, samme aften:**

- Lige efter genåbning kan listen over krævede kontroller være tom eller grøn i 5 til 15 minutter. Tom er ikke grøn.
- En overvågning skal kende alle krævede kontroller ved navn, ellers melder den grønt for tidligt.
- Toget læser ikke `hold` igen, når det har prøvet sammenlægningen. Kun kladde standser det dér.
- `docs/FEATURE_STATUS.md` er genereret og har et loft. To PR'er kan hver især holde det og tilsammen bryde det, så hele rækkefølgen prøves lokalt med `git merge-tree`, og hver PR's nye udgave prøves igen.
