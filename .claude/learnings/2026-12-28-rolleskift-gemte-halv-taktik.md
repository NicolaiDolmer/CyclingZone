# Et rolleskift gemte rollen, men ikke planen (#9993)

**Symptom:** Efter et skift til fx fri rolle blev kun en del af taktikken gemt. "Gem resten" fejlede igen og igen, og
kun en genindlæsning hjalp. Samme fane bruges på løbssiden og i planlægningen, så begge var ramt.

**Rodårsag:** Tre ting oven i hinanden. (1) `pickRole` ændrede kun rollen; rytterens gamle opgaver blev i kladden, også
når den nye rolle ikke må have dem. (2) Et gem var to skrivninger: rollerne først, så ordren, som serveren afviste med
`stage_plan_task_not_for_role`. Et nyt forsøg sendte samme ugyldige plan. (3) Rollen gælder resten af løbet, men kun
den åbne etapes ordre blev sendt, så senere etapers planer kunne blive ugyldige uden et ord.

**Fix:** Kladden er spillerens egne valg; det viste og gemte udledes af kladden og rollerne (`roleChangePlans9993.ts`). En
plan, der ikke er gyldig i rollen, vises som rollens forslag med en note ved rytteren. Skiftes rollen tilbage, kommer hans
egen plan igen. En gyldig plan røres ikke. `PUT /stage-roles` tager ordrerne med, prøver dem mod de nye roller før
noget skrives, og `save_race_tactics_plan_9993` skriver begge dele i én transaktion. Fejlkoderne har fået ord på alle sprog.

**Læring:** Når to felter valideres mod hinanden, skal de ændres sammen i kladden og skrives sammen. "Prøv igen" må aldrig
sende præcis det, serveren lige har afvist. En mock, der altid svarer `{ok:true}`, kan ikke finde den slags: prøven her
afviser med de samme regler som serveren.

**Fund i review:** Første udgave rettede også udgåede rytteres planer og gættede deres rolle, så serveren afviste hele gemmet,
og ingen kunne rette det. Bagefter viste serveren sig selv at have samme spærring: et rollegem sletter den udgåedes rolle på
etapen, og så passede hans gemte plan ikke. Serveren kræver nu kun, at den er en plan, en rolle kan have. Læring: når "alt eller intet" indføres, bliver hver enkelt afvisning en spærring af det hele. Gå
alle serverens afvisninger igennem, og giv hver en vej videre (her også en etape, der starter, mens fanen er åben).
