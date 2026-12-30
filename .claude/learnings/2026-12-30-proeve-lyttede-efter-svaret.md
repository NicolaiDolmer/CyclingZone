# En prøve på samtidige gem lyttede først efter svaret (#3374)

**Hvad skete der?** Main blev rød efter #10038. Databasen svarede rigtigt nej, men prøven talte svaret som en fejl.

**Root cause:** Prøven startede et kald, ventede på COMMIT og begyndte først bagefter at lytte efter afslaget.
Kom afslaget før COMMIT havde svaret, var der ingen til at tage imod det, og Node stopper så prøven.

**Fix:** `assert.rejects` omslutter kaldet, før låsen slippes.

**Forhindret-fremover:** I prøver med to forbindelser skal `assert.rejects(kald)` oprettes i samme linje som kaldet, aldrig efter en `await`.
