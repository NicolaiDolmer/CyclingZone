# Tænding og tilbagevej for løn efter niveau (#9003)

1. Verificér søndagens lås og publiceringsfunktioner i målmiljøet efter migrationen.
   Behold lønvalget på `v4`. Efter ejerens godkendelse validerer og skriver ops
   `rider_production_value_level1_params` i `private_config` med
   `backend/scripts/ops/setPrivateConfig.mjs`. Brug først `--dry-run` med en
   privat JSON med `model_id: "level1"` og `salaries` med én løn pr. helt niveau.
   Hold filen og rapporterne uden for repoet.
2. Kør `backend/scripts/dev/salaryLevelPreview9003.mjs` med et privat eksportdatasæt
   og en privat destinationsfil. Scriptet læser kalibreringen fra målmiljøet.
   Sammenlign den samlede lønsum for samme population og gennemgå ændringer
   pr. type og hold. Ejerpreviewet `/api/admin/value-preview?wage=level1`
   kan afprøves, mens lønvalget stadig er `v4`.
3. Vælg en ordinær søndag, hvor sæsonskiftet ikke spærrer, og dagens job
   endnu ikke har claimet dagen. Planlæg et vindue uden oprettelser, backfills,
   signeringer og forlængelser, fra før skiftet til efter kontrollen. Udsæt
   skiftet, hvis vinduet ikke kan sikres. Efter ejerens ja skifter ops
   `rider_production_value_model` til `level1` **søndag lige før kl. 14 dansk tid**.
   Behold det valgte prisflag og pris-trin. Hold kalibreringen fast gennem kørslen.
4. Kontrollér en afsluttet række for dagen i `rider_value_sunday_log` med
   `wage_model = 'level1'` og den forventede `price_model`. Kontrollér samme
   modeller i jobloggen, ingen alarm om sprunget løngrundlag, samt at
   beregnelige ryttere får det forventede grundlag. Kontrollér eksisterende
   kontrakter samt tilbud på ny kontrakt og forlængelse. Færdiggør derefter
   de godkendte tekster og patch note ved tænding.

**Ved afbrud.** Næste timetick inden for søndagsvinduet kan overtage en gammel,
ufærdig lås. En afsluttet række uden lønmodel betyder ved den nye kørsel, at
jobbet publicerede priser og sprang løn over. Dagen genkøres ikke automatisk.
Sæt lønvalget tilbage, før skiftevinduet åbnes, hvis level1-publiceringen udebliver.

**Sent nedbrud.** Låsen kan først overtages efter 30 minutter, og sidste forsøg er
søndag kl. 23. Stopper processen hårdt under 30 minutter før det, eller under selve
det sidste forsøg, udebliver ugens opdatering. Intet er halvt skrevet, og næste
søndag tager det hele. Det er valgt frem for en kortere lås eller forsøg om
mandagen: før #9003 spærrede et hårdt stop altid resten af søndagen.

**Tilbagevej efter publicering.** Skift til `v4` i et tilsvarende søndagsvindue
lige før kl. 14. Bekræft, at den forrige kørsel er afsluttet, og kontrollér den
nye publicering med `wage_model = 'v4'`. Behold søndagens låserække. Aftaler
indgået eller forlænget under level1 beholder deres aftalte løn.

**Tekster til godkendelse ved tænding**

- `help.json` · `sections.riders.salary.text`
- `help.json` · `sections.contracts.frozenSalary.text`
- `help.json` · `sections.contracts.extendContract.text`
- `help.json` · `sections.contracts.freeAgents.text`
- `finance.json` · `hint.salary.body`
- `rider.json` · `manage.extend.newSalaryHint`
