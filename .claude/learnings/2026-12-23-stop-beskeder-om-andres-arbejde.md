# Stop-beskeder om arbejde, andre allerede har i gang (#8331)

**Symptom:** Den primære session fik seks gange "Spoerg ejeren nu" om PR'er, som merge-sessionen selv havde sat på hold. Andre sessioner fik "ikke pushet", mens det påkrævede forhåndstjek før push stadig stod i kø.

**Årsag:** Begge linjer så kun på tilstanden (stille, ikke pushet), ikke på om nogen allerede var i gang med den.

**Rettelse:** `scripts/hooks/lib/running-work.mjs` svarer på de to spørgsmål ud fra filer, der findes i forvejen: Claudes sessionsliste og `verify-lock.ps1`s pladser. Er svaret ukendt, vises linjen.

**Forebyggelse:** En besked, der beder nogen handle, skal først tjekke, om handlingen allerede er i gang, og hvem den hører til. En skjult linje må aldrig huskes som vist, for så kommer den ikke, når den bliver sand.

**Samme dag, ejeren så alle beskederne:** `systemMessage` vises for ejeren, og `decision: block` giver linjen "stop hook problem". Beskeder til Claude går nu kun gennem `additionalContext` (`scripts/hooks/lib/tell-agent.sh`). Dokumentationen sagde ikke, hvad ejeren ser, så det blev målt i rigtige sessioner først.

**Kendt grænse:** Toget skriver kun "label hold", også når PR'en samtidig har røde tjek. Derfor beholder merge-sessionen linjen.
