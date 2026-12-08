# 2026-12-08: Lås ved indgangen til tunge verifikationer

Refs #9303

Flere sessions startede backend-testpakken, ESLint og i18n-tjekket direkte. Den manuelle wrapper beskytter kun de kald, der kommer gennem den. Den registrerede CPU-belastning på NDOLMERPC nåede 96 %.

De normale lokale indgange tager nu selv et slot i Git-repoets fælles semafor. Kombinationer som preflight og i18n arver samme slot, så en overordnet kommando aldrig venter på sig selv. Bevar bypass ved CI og under akut fejlsøgning. Når en ny tung indgang tilføjes, prøv både direkte kald og kald under en eksisterende lås. Køposter udløber ved deres frist og fjernes ved adgang. Tidligere poster uden egen frist udløber efter den gamle standard. Status viser ventende job og adgangsårsagen. Samtidighed måles på de kørende kommandoer. CPU kan stadig toppe ved kun to slots, fordi hvert job selv kører på flere tråde.
