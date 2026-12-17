# To prognose-modeller modsagde hinanden på samme side (#9230)

**Symptom:** den samlede prognose kunne stå langt over den højeste ryttertype på samme rytters Scouting-fane.

**Rodårsag:** #8604 skiftede beregningen af det store tal, men typelisten blev stående på den gamle fart-model med potentialet som mål. Kommentarer, tekst (`typesPaceNote`) og en test sagde stadig "samme regel", men testen kørte kun med kontakten slukket. Et gæt på sæsonens længde (det højeste mål nogensinde) og en startfart fra før XP-systemet gjorde desuden det store tal for højt.

**Rettelse:** én simulering gemmer alle typer; det store tal er pr. konstruktion det højeste af dem. Skærmen læser begge dele fra samme række.

**Forebyggelse:**
- Test på svaret til fladerne med kontakten TÆNDT, plus 400 tilfældige ryttere gennem beregning og visning.
- Vagt på de gemte rækker efter hver fuld kørsel (Sentry, `check: one-prognosis`).
- Når en beregning skiftes bag en kontakt: find alle flader, der påstår "samme regel", og test dem med kontakten tændt.
