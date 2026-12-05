# Notifikationer: undersøgelse og forslag (5/12, spor 10)

> Roadmap-idé "Much better notifications". Kun læsning, intet er bygget. Før og efter med rigtige skærmbilleder: [`wireframes.html`](wireframes.html) (billeder i `billeder/`: A-opt-in.png, A2-iphone.png, B-indstillinger.png).
> Tal om spillere er private og står ikke her. Rå tal ligger i dirigentens private noter. Her står kun forholdstal.
> Hjem-issue: #8784. Bygger på låste ejer-beslutninger, der ikke genåbnes her:
> - **#8149 (ejer 13/11):** ingen beskeder til spillerne via Discord. De flyttes til browser-push, og bagefter slukkes botten. Leverance 3 (en opfordring i spillet til at slå push til, Android først) og leverance 4 (push dækker de typer, der i dag kun findes på Discord) er netop forslag 2-4 her.
> - **#9092 (ejer 3/12):** indbakken bliver et handlingscenter med gruppering, handlinger og filtre. Forslag 5 om mindre støj hører hjemme der og bygges ikke separat.

## Kort fortalt

1. **Push har lav tilslutning, og den lille gruppe sidder næsten kun ved en computer.** Abonnenterne er overvejende Windows-desktop. Der er kun en enkelt Android-telefon og ingen iPhones. Push når altså ikke spillerne der, hvor push giver mest mening, nemlig på telefonen.
2. **Spilleren bliver næsten aldrig spurgt.** Der findes kun to indgange: et tilbud efter et bud på en auktion, der slutter samme dag (vises én gang pr. browser og aldrig igen efter "Ikke nu"), og et kort langt nede på profilens notifikationsfane. De fleste spillere byder sjældent på auktioner, der slutter samme dag, og ser derfor aldrig tilbuddet.
3. **Vi kan ikke måle tragten.** Der logges ikke, hvornår tilbuddet vises, eller om spilleren svarer ja, nej eller bliver afvist af browseren. Det sker kun i localStorage. Hvor mange der afviser, ved vi ikke: ingen evidens.
4. **Indbakken er for støjende.** En aktiv spiller får ca. 5-6 in-app-notifikationer om dagen. Flere typer bliver læst sjældnere end hver tredje gang (sponsorbetaling, assistenten udtog truppen, bestyrelsesopdatering, akademi-intag, sæson start/slut). De vigtige beskeder (overbudt, modbud, transfertilbud, vundet auktion) bliver læst 85-100 % af gangene, men drukner i resten.
5. **Indstillingerne er spredt.** Push har 5 kategorier, Discord-DM (som skal udfases, #8149) har 6 andre nøgler, mail har kun "afmeld alt" via link, og løbspåmindelse og forum er egne kort. Spilleren kan ikke se ét sted, hvad han får, og hvor han får det.
6. **Der mangler vigtige øjeblikke.** Ingen notifikation når en rytter bliver skadet, når træningsplanen er løbet ud eller mangler, eller når en fulgt rytters auktion snart slutter (kun når den starter).

## 1. Hvorfor så få slår push til

| Led | Hvad koden gør i dag | Problem | Kilde |
|---|---|---|---|
| Hvornår der spørges | Kun efter et bud på en auktion, der slutter i dag, og på profilfanen | Det øjeblik rammer få spillere. Løbsresultater og udtagelsesfrister, som alle spillere har, spørger aldrig | `frontend/src/pwa/push/pushSupport.ts` `shouldOfferAfterBid`, `AuctionsPage.jsx:959` |
| Hvor mange gange | Én gang pr. browser, aldrig igen efter "Ikke nu" | Et nej i et dårligt øjeblik er permanent, selvom browserens egen dialog aldrig blev brugt | `writeOfferAnswered` |
| Bundpladsen | Tilbuddet bruger slot-typen `install` med laveste prioritet | Samtykke, release-banner og NPS vinder altid. Tilbuddet kan derfor være blokeret netop i det ene øjeblik, det må vises | `PushOptInOffer.tsx`, `bottomSlot.ts` (`install: 0`) |
| iPhone | Push kræver, at appen er installeret på hjemmeskærmen. Uden installation viser kortet en vejledning | Vejledningen ligger kun på profilfanen. Tilbuddet efter et bud springer iOS over helt | `pushSupportState` → `ios-install` |
| Android | Virker i Chrome uden installation | Fungerer teknisk, men spilleren spørges sjældent, og kun én Android-telefon har sagt ja | DB, aggregeret |
| Sprog | EN og DA findes (og ES/FR/NL). Teksten er god og kort | Ikke et problem | `public/locales/*/common.json` `push.*` |
| Stille timer og loft | 22-08 i spillerens tidszone, højst 6 om dagen, fast | Spilleren kan ikke flytte stille timer. Teksten lover det, men der er ingen indstilling. Det er fint som standard | `pushService.js` |
| Måling | Intet logges | Vi kan ikke se, hvor tragten lækker | grep: ingen `push_offer`-events |
| Holdbarhed | Ingen fejlende eller forældede abonnementer. Enkelte er forsvundet (`gone`), dvs. spilleren eller browseren har slået push fra igen | Systemet er sundt. Problemet er tilslutningen, ikke leveringen | DB |

**Konklusion:** Motoren er i orden (levering, loft, stille timer, resuméer). Det er indgangen, der er for smal.

## 2. Hvad sendes, og er det det rigtige

**Push (5 kategorier):** Løb og frister fylder mest. Bagefter kommer auktioner, resuméer og transfers. Kategorien "frister" indeholder `selection_warning`, som er den næststørste in-app-type, så den kan give push næsten dagligt. Det er grænsen til støj.

**In-app** (læst-andel, 14 dage, alle hold med beskeder):

| Gruppe | Typer | Læst | Vurdering |
|---|---|---|---|
| Afgørende | `auction_outbid`, `transfer_counter`, `academy_signed`, `auction_won`, `transfer_offer_received`, `watchlist_rider_auction`, `scout_report_ready` | 83-100 % | Skal frem, også som push |
| Nyttige | `selection_warning`, `contract_expiring`, `transfer_interest`, `career_milestone` | 63-68 % | Behold. `selection_warning` samles til én pr. løbsdag i push |
| Resultater | `stage_result`, `race_result` | ca. 40 % | Den største strøm. Bør blive til ét dagligt løbsresumé i indbakken, ikke én pr. etape og pr. løb |
| Støj | `sponsor_paid`, `assistant_filled_squad`, `board_update`, `academy_intake_ready`, `season_started/ended`, `contract_expired_release`, `squad_below_minimum` | 5-30 % | Saml dem i "Klubnyt" (én række pr. dag), eller vis dem kun som aktivitet. Flere går til hold, der ikke har været aktive i ugevis |

**Dubletter:** `auction_outbid` findes i tre kanaler (in-app, push, Discord-DM) med hver sin indstilling. `selection_warning` dækker tre forskellige afsendere (løbsdækning, tilgængelighed og påmindelse). `stage_result` og `race_result` for samme løb kommer hver for sig.

**Mail:** Mail bruges rigtigt. Det er kun en velkomstmail, en dag 1-mail, et ugentligt "du var væk"-resumé (højst 2 pr. fravær) og kampagner. Ingen ændring foreslås.

**Discord-DM:** Skal udfases (#8149, ejer 13/11). I dag er den slået til som standard, men kræver en forbundet Discord-konto, og det har kun en mindre del af de aktive spillere. Tre DM-typer har ingen push i dag: `watchlist_rider_auction`, transfersvar (`transfer_offer_accepted`/`rejected`) og `board_update`. De skal have push, før botten slukkes (#8149 leverance 4).

**Manglende øjeblikke** (fundet med grep, ingen `notifyUser` i skade- og træningskoden):
- Rytter skadet eller rask igen (afgør udtagelse).
- Træningsplanen udløber eller mangler (ejeren: "træning fra dag ét").
- Auktion på en rytter fra ønskelisten slutter om under 30 min (i dag får man kun besked, når den starter).
- Transfervinduet lukker (`deadline_day_warning` findes, men tjek om den bliver sendt).
- Ungdomsintag og løbsresultat findes allerede.

## 3. Benchmark

Kun det, der er verificeret i kilder, står som fakta. Resten er markeret.

| Spil/kilde | Hvad de gør | Lære for os |
|---|---|---|
| Hattrick | Push for kampe, man følger, og har på roadmappet haft "nye bud på spillere du køber/sælger" og en advarsel om manglende træningskamp. Påmindelser er en betalt Supporter-funktion ([roadmap](https://wiki.hattrick.org/wiki/The_Hattrick_roadmap), [app](https://apps.apple.com/us/app/hattrick-football-manager/id483569714)) | Bud og "du har glemt noget" er kernen. Push hører til appen på telefonen |
| Football Manager Mobile 2026 | Manualen forklarer push-tilladelse pr. platform. iOS kræver hjemmeskærm, Android sættes via lås-ikonet ([manual](https://community.sports-interactive.com/sigames-manual/football-manager-mobile-2026/match-day-r5263/)). FM-desktop har "news settings" pr. emne, og spillere klager over oversvømmelse fra ønskelisten ([forum](https://community.sports-interactive.com/forums/topic/595787-how-to-change-portal-messages-settings-getting-flooded-with-messages-on-my-shortlisted-players/)) | Indstilling pr. emne er standard. For mange beskeder om ønskelisten irriterer |
| Flashscore / Soccerway / Forza | Standard pr. sport, og en klokke pr. hold eller kamp til at overstyre ([Flashscore](https://www.flashscore.com/faq/notifications), [Forza](https://help.forzafootball.com/push-notifications/how-do-i-change-my-default-notifications)) | En "klokke" direkte på objektet (rytter, løb, auktion) er det mønster, spillerne kender |
| web.dev og leverandører (OneSignal, Braze, Airship) | Spørg i egen UI før browserens dialog, spørg efter spilleren har set værdien, og spørg igen efter en pause, fordi et nej i egen UI ikke brænder browserens ene chance ([web.dev](https://web.dev/articles/push-notifications-permissions-ux), [OneSignal](https://documentation.onesignal.com/docs/en/prompt-for-push-permissions), [Braze](https://www.braze.com/docs/developer_guide/platform_integration_guides/web/push_notifications/soft_push_prompt/)). Opt-in på web ligger typisk på 5-20 % ifølge leverandørerne selv ([iZooto](https://izooto.com/blog/increase-push-notification-opt-in-rate), [Xtremepush](https://www.xtremepush.com/blog/web-push-notifications-how-to-get-more-opt-ins)) | Vi gør det første rigtigt. Vi gør det for sjældent, og vi spørger aldrig igen |
| Top Eleven, OS Football, Pro Cycling Manager | Søgningen gav intet brugbart. **Ingen evidens.** Antagelse fra kendt praksis: Top Eleven sender påmindelser om træning og kamp | Bør tjekkes på en telefon, før vi bruger det som argument |

## 4. Forslag (prioriteret efter effekt pr. indsats)

| # | Forslag | Effekt | Indsats | Én PR |
|---|---|---|---|---|
| 1 | **Mål tragten:** tæl "tilbud vist", "ja", "ikke nu", "browser afviste" og "slået fra igen" i et event pr. kontekst (ingen nye udgifter, eksisterende event-log) | Forudsætning for alt andet | Lille | Ja |
| 2 | **Flere spørge-øjeblikke + spørg igen:** (a) første gang spilleren åbner et løbsresultat, (b) når en udtagelsesadvarsel bliver åbnet, (c) et kort øverst i indbakken. "Ikke nu" giver 14 dages pause, højst 3 gange. Egen slot-type `push` med højere prioritet end `install` | Størst. Rammer alle spillere i stedet for de få auktions-byderne | Lille-mellem (kun frontend) | Ja |
| 3 | **Telefonen først:** på Android viser tilbuddet "Få besked på telefonen". På iPhone kombineres det med installationen (installér → så spørger jeg). Kortet på profilen fortæller desktop-spilleren, at telefonen også kan få besked | Flytter push derhen, hvor det virker | Lille-mellem | Ja |
| 4 | **Én samlet indstillingsside "Notifications":** én tabel med emne × kanal (Indbakke · Push · Mail), testknap til push, og stille timer, der kan flyttes. Discord er ikke med (#8149). Push-emnerne udvides med de tre typer, der i dag kun findes på Discord (ønskeliste, transfersvar, bestyrelse), så ingen mister en besked, når botten slukkes | Spilleren forstår og stoler på det. Låser #8149 op | Mellem (frontend + lille backend-mapping, ingen migration hvis jsonb genbruges) | Ja |
| 5 | **Mindre støj i indbakken:** et dagligt løbsresumé i stedet for etape- og løbsrækker, en daglig "Klubnyt"-række for sponsor, bestyrelse, assistent og sæson, og ingen klub-støj til hold, der har været inaktive i over 14 dage. **Bygges som en del af #9092**, ikke separat | Det vigtige bliver set. Badge-tallet betyder noget igen | Mellem | Under #9092 |
| 6 | **Nye vigtige øjeblikke:** rytter skadet/rask, træningsplan udløber/mangler, auktion på ønskeliste-rytter slutter snart | Rammer de beslutninger, der faktisk koster | Mellem (én type ad gangen) | Én pr. type |
| 7 | **Frister i push:** højst én `selection_warning`-push pr. løbsdag | Mindre risiko for, at spilleren slår push fra | Lille (backend) | Ja |

**Rækkefølge:** 1 og 7 kan bygges straks som rent teknisk arbejde (dirigent-go 5/12). 2 og 3 kræver ejerens ja til wireframes og tekst. 4, 5 og 6 er designbeslutninger, der hver kræver sit eget ejer-ja.

## 5. Ejer-spørgsmål (stilles af dirigenten, ét ad gangen)

1. Wireframe A: må push-tilbuddet vises flere steder og komme igen efter 14 dage (højst 3 gange)?
2. Wireframe B: én samlet indstillingsside med emne × kanal (Indbakke · Push · Mail), hvor push også får de tre typer fra Discord (#8149)?
3. Indbakken: må løbsresultater og klubnyt samles til én række pr. dag (som en del af #9092)?
4. Hvilke nye øjeblikke først: skade, træningsplan eller auktion på ønskeliste?
