# En undtagelse i et design blev bygget uden at være et spørgsmål til ejeren (#9935)

**Symptom:** 26/12, sæsonens sidste dato, kom der ingen træning fra løb. En spiller opdagede det, ikke en alarm.

**Rodårsag:** Designet for #7982 (15/11) havde "ikke sæsonens sidste dato" som en linje under Afgrænsning. Den stod ikke blandt ejerens valg. En prøve låste den fast, og springet blev regnet som planlagt, så det gav hverken log eller alarm.

**Rettelse:** Springet er fjernet, og en fri rytter hentet samme dag kan stadig trænes, også når sæsonen er skiftet.

**Lære:** En afgrænsning, som en spiller kan mærke, er et ejerspørgsmål før byg. Læs afgrænsningerne i designet igennem ved go. En spillervendt kørsel, der springer over, skal kunne ses i loggen.

**Prøver:** `trainingFinalDate9935.pglite.test.js`, `trainingSettleRaceSession7982.test.js`.
