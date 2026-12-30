# Invitationen til årsmødet kom, før siden kunne vise forslaget (#9954)

**Hvad skete der?** Under sæsonskiftet fik en spiller beskeden om årsmødet, men bestyrelsens side var tom.

**Root cause:** Forslaget skrives ved sæsonslut, og beskeden blev sendt i samme skridt (#5752). Da sæsonen siden blev
åbnet til sidst i skiftet (#9302), blev beskeden stående, hvor den var. Siden viser kun den aktive sæsons forslag.
Fristen begyndte samtidig og for tidligt. Desuden regnede fristen på siden altid med det korte vindue, mens
reservejobbet gav aktive spillere det lange.

**Fix:** Forslaget skrives uden starttidspunkt. Når sæsonen er åbnet, sætter skiftet start og frist og sender
beskeden. Reservejobbet bruger samme kode og venter også på, at sæsonen er åben.
Den lange frist, der er lovet ved åbningen, gælder også, hvis spilleren bliver væk imens.

**Forhindret-fremover:** Prøver for ventende sæson, åbning, genforsøg, afbrudt skifte og fejlet besked. En prøve kører
hele skiftet på driftens tabeller, afbryder det to steder og kræver, at sæsonen er åben, når beskeden skrives.

**Læring:** Flyttes det tidspunkt, hvor noget bliver synligt, skal alle beskeder, der linker til det, flyttes med.
