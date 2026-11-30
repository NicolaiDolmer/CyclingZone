# Owner voice: godkendte sætninger

> Refs #8944 punkt 4. Samling af sætninger, som ejeren (Dolmer) selv har godkendt ordret i spillertekst.
> Brug dem som reference, når der skrives ny spillertekst: sådan lyder Dolmer. Skriv ud fra dem, ikke ud fra en AI-skabelon.
>
> Hører sammen med:
> - [`docs/TONE_OF_VOICE.md`](../TONE_OF_VOICE.md) (reglerne)
> - [`scripts/tone-slop-patterns.json`](../../scripts/tone-slop-patterns.json) (forbudslisten, CI-gate `scripts/tone-check-slop.mjs`)
>
> **Regel:** når ejeren godkender en ny formulering, tilføjes den her med dato og kilde. Når ejeren afviser en, tilføjes mønstret til forbudslisten samme dag.

## Hvad der kendetegner dem

- Almindelige sætninger. Subjekt, verbum, faktum. Ingen opsætning før pointen.
- "Jeg" om det, Dolmer har lavet. "Du" om spilleren, én ad gangen.
- Siger konkret, hvad der er ændret ("træning og udvikling", "loft over evnerne"), ikke at noget er "helt nyt".
- Varme uden floskler: "Tak fordi du er med." i stedet for sentimentale win-back-linjer.

## 2026-11-30 · S6-mailen ("started", #8396, PR #8943)

Kilde: `backend/lib/emailTemplates.js`, `S6_COPY.{da,en}.started`. Godkendt linje for linje af ejeren.

### Dansk

| Sted | Sætning |
|---|---|
| Åbning (aktiv) | Jeg har lavet træning og udvikling om. Der er ikke længere et loft over dine rytteres evner. |
| Åbning (en tid væk) | Det er et stykke tid siden, du sidst var inde. |
| Åbning (længe væk) | Det er længe siden, du sidst var inde, og der er sket meget i spillet. |
| Emnelinje | Sæson 6 er startet, og dit hold er der stadig |
| Emnelinje | Intet loft over rytternes evner i sæson 6 |
| Billede-intro | Sådan ser den nye træningsside ud: |
| Punkt | Du kan se de næste syv dage, og hvornår der er løb, så du ved, hvem der skal køre, og hvem der skal træne. |
| Punkt | Når du træner, kan du se XP tælle op rytter for rytter, og de evner, der stiger, bliver markeret. |
| Kort | På den nye planlægningsside kan du se stigninger og brosten i et løb, før du udtager holdet. |
| Afslutning | Akademiet har fået sin egen side. Resten står i patch notes. |
| Afslutning | Driller noget, eller har du en idé, så skriv til mig på Discord. |
| Afslutning | Tak fordi du er med. |
| Fælles | Dit hold og dine ryttere er der stadig, og du logger ind som før. |
| Fælles | Jeg vil gerne høre, hvad du synes, jeg skal bygge som det næste. |

Ejerens egen omskrivning af en afvist åbning (30/11), samme fakta i én almindelig sætning:

> Sæson 6 er gået i gang. Jeg har lavet træning og udvikling om, og den største forskel er, at der ikke længere er et loft over dine rytteres evner.

### English

| Where | Sentence |
|---|---|
| Opening (active) | I've reworked training and development. Your riders no longer have a cap on their abilities. |
| Opening (away a while) | It's been a while since you last logged in. |
| Opening (away long) | It's been a long time since you last logged in, and a lot has happened in the game. |
| Subject | Season 6 has started, and your team is still there |
| Subject | No cap on rider abilities in Season 6 |
| Image intro | This is the new training page: |
| Point | You can see the next seven days and which of them have races, so you know who races and who trains. |
| Point | When you train, you see XP count up rider by rider, and the abilities that go up are marked. |
| Card | On the new planning page you can see the climbs and cobbles in a race before you pick your team. |
| Closing | The academy has its own page now. The rest is in the patch notes. |
| Closing | If something bugs you or you have an idea, write to me on Discord. |
| Closing | Thanks for playing. |
| Shared | Your team and riders are still there, and you log in the same way as before. |
| Shared | I'd like to know what you want me to build next. |

### Afvist samme dag (står nu på forbudslisten)

<!-- tone-check-slop: citater af afvist tekst, så fremtidige skribenter kan se forskellen -->

| Afvist | Hvorfor |
|---|---|
| "bygget om fra bunden" / "rebuilt from the ground up" | Kliché, siger ikke hvad der er ændret |
| "helt nyt" | Hype-forstærker |
| "Det største er, at ..." / "The biggest change: ..." | Opsætning + afsløring |
| "Det, dine ryttere træner og kører, er det, de bliver til." | Spejl-slogan |
| "venter på dig" / "waiting for you" (om holdet) | Sentimental win-back-floskel |
| "Thanks for being part of it" / "There's more" | Floskel / tom teaser |
| "Du logger ind med den samme konto som før" | Stiv manual-sætning |
