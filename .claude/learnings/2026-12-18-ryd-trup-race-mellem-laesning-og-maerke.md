# Ryd trup: auto-ryttere mellem tomhedslæsning og mærke (#9504/#9506)

**Fejl:** Ryd læste først, hvilke løb der var tomme, og skrev derefter ryddet-mærket. Assistentens tick kunne indsætte auto-ryttere i det vindue, og gemmet udelod løbet, så ryttere blev stående efter "ok".

**Rodårsag:** check-then-act over to kald uden lås. Holdlåsen beskytter først, når mærket står.

**Rettelse:** efter mærket slettes is_auto_filled-rækker i de tomme løb uden manuel rytter (mærket stopper nye inserts under holdlåsen). Fejl kaster i stedet for falsk ok.

**Forebyggelse:** ved "læs tilstand, skriv beslutning" mod data, som en baggrundsjob også skriver: find vinduet og ryd op efter låsen er sat, eller flyt hele forløbet ind i én DB-funktion. Prøven skal indsætte i vinduet (mock mellem læsning og mærke).
