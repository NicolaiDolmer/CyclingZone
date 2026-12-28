# En kort 502/504 fra databasen gav spilleren en fejl (CYCLINGZONE-CB)

**Hvad skete der:** 28/12 fejlede én læsning af ulæste beskeder med "Supabase unavailable (HTML error page)". Databasens egen log havde ingen fejl i det minut.

**Rodårsag:** Vores genforsøg dækkede 521-525, og SDK'et dækker 503 og 520. 502 og 504 faldt mellem de to. Om det var netop dét, der skete, vides ikke: hverken statuskode eller antal forsøg blev gemt.

**Rettet:** Læsninger prøves igen ved 502/504, når svaret kom inden for 5 sekunder. Et langsomt 504 betyder ofte, at databasen er presset, og prøves ikke igen. Skrivninger er uændrede. Status og antal forsøg står nu på fejlen i Sentry og i loggen.

**Fang den næste gang:** Ved en ny udgave af SDK'et sammenlignes dets liste (`RETRYABLE_STATUS_CODES`) med listerne i `supabaseFetchRetry.js`: hver kode skal have præcis én ejer.
