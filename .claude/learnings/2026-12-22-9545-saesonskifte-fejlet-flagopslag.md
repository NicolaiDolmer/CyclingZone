# Sæsonskiftet læste et fejlet kontaktopslag som slukket (#9545)

**Fund:** `loadHumanSeasonEndTeams` spurgte kontakten `board_profile_abilities_9545` én gang for alle hold. Et fejlet opslag gav "slukket" uden genforsøg og uden log. Var kontakten tændt, ville alle hold få næste sæsons mål ud fra den gamle holdtype, og ingen ville opdage det. Fundet af den uafhængige kontrol, før kontakten blev tændt.

**Årsag:** "fejl = slukket" er rigtigt for en side, der kan hentes igen. Det er forkert for en kørsel, der skriver ét varigt resultat for alle.

**Samme fejl ét lag nede:** et parkeret hold, der har tilmeldt sig igen, får sit mandat senere i samme skifte og læste kontakten selv. Fundet af den uafhængige kontrol af rettelsen.

**Rettelse:** kun `processSeasonEnd` læser strengt (`readBoardProfileAbilitiesForSeasonEnd`): tre genforsøg over seks sekunder, derefter stop før første skrivning. Fejlen har samme type som det andet forhåndstjek, så admin-ruten frigiver sit krav, og cron prøver igen hvert minut. Svaret sendes med ned gennem `runParkingSweep` til de genindplacerede hold, så der kun er ét opslag i hele skiftet. Databasens fejltekst står i alarmen. Løn, forhåndsvisning og siderne er uændrede.

**Forebyggelse:** en engangskørsel, der skriver varige resultater for alle hold, skal læse sine kontakter strengt og før første skrivning. Prøven skal vise både nul skrivninger ved stop og en ny kørsel, der fuldfører.
