# Enter valgte ikke landet i det søgbare landefelt (#9447)

Skrev man "danm" og trykkede Enter eller Udført, sprang feltet tilbage til
"Alle lande". React Arias ComboBox vælger kun det, der er fremhævet i listen,
og den fremhæver ikke selv det første fund. Mine prøver trykkede altid pil ned
før Enter, og så er noget fremhævet. Den uafhængige kontrol fandt fejlen.

- Prøv den korteste vej, en spiller tager: skriv og tryk Enter.
- "Udført" på telefonen sender ikke Enter. Den fjerner kun fokus og skal prøves
  for sig.
- En prøve af et felts mål skal også måle pladsen omkring det. Negative
  margener kan ikke ses i feltets egen størrelse.
- React Aria sender et kunstigt blur til feltet, når et fund fremhæves. Kode, der
  skal køre, når feltet forlades, skal først se, om feltet stadig er aktivt.
- Første rettelse valgte ved ethvert blur, så et klik udenfor og Tab også valgte
  landet. "Udført" skal skelnes fra dem: intet tryk, intet Tab og intet nyt felt.
  Prøv alle måder at forlade et felt på, ikke kun den, der skal virke.
- Komponentprøven var grøn for Tab, men browseren valgte stadig landet: dér tegner
  React om mellem capture og bubble. Tastatur skal prøves i en rigtig browser.
