# Sæsonskiftet læste et fejlet kontaktopslag som slukket (#9545)

**Fund:** `loadHumanSeasonEndTeams` spurgte kontakten `board_profile_abilities_9545` én gang for alle hold. Et fejlet opslag gav "slukket" uden genforsøg og uden log. Var kontakten tændt, ville alle hold få næste sæsons mål ud fra den gamle holdtype, og ingen ville opdage det. Fundet af den uafhængige kontrol, før kontakten blev tændt.

**Årsag:** "fejl = slukket" er rigtigt for en side, der kan hentes igen. Det er forkert for en kørsel, der skriver ét varigt resultat for alle.

**Rettelse:** kun `processSeasonEnd` læser strengt (`readBoardProfileAbilitiesForSeasonEnd`): tre genforsøg over seks sekunder, derefter stop før første skrivning. Fejlen har samme type som det andet forhåndstjek, så admin-ruten frigiver sit krav, og cron prøver igen hvert minut. Løn, forhåndsvisning og siderne er uændrede.

**Forebyggelse:** en engangskørsel, der skriver varige resultater for alle hold, skal læse sine kontakter strengt og før første skrivning. Prøven skal vise både nul skrivninger ved stop og en ny kørsel, der fuldfører.
