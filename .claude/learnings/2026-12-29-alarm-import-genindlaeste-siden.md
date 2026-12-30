# En alarm til fejlsøgning kunne genindlæse siden (#10001)

- **Hvad skete der:** blev siden åbnet to gange lige efter hinanden i WebKit, genindlæste den ofte sig selv et sekund senere. På GitHub skete det i 25 af 36 gennemløb.
- **Hvorfor:** alarmen om afkortede læsninger hentes i baggrunden. Koden fangede selv fejlen, men Vite melder den på `vite:preloadError`, før koden når at se den, og den melding bestilte genindlæsningen. Efter én fejl var alarmen desuden slukket, til siden blev åbnet igen.
- **Rettelsen:** en import, siden ikke har brug for, hentes med `importWithoutReload()`. Undtagelsen sidder på netop den fejl, så andre filer stadig redder siden. Alarmen prøver igen, højst fem gange og med et minut imellem.
- **Fremover:** et `catch` på en dynamisk import er ikke nok til at gøre den ufarlig. Kan siden undvære filen, skal importen selv sige det.
