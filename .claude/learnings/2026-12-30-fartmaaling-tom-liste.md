# Fartjobbet kaldte en forbedring en forringelse (#9156, #9021)

**Symptom:** Fartjobbet blev rødt på Ryttere (hop 0,099 mod loftet 0,030) på en PR, der ikke rørte siden.

**Rodårsag:** Målingen brugte e2e-mockens tomme rytterliste. #10065 holder plads til en fuld side på 50, og den plads faldt sammen, når svaret var tomt. En spiller får altid 50 på den ufiltrerede side. Målt med 50 ryttere faldt hoppet fra 0,108 til 0,000.

**Rettelse:** Ryttere måles med en fuld side. Lofterne er uændrede.

**Forebyggelse:** Viser listen ikke 50 ryttere, melder målingen selv fejl i stedet for at måle en tom side.

**Lære:** Et loft er kun så godt som de data, siden måles med. Tjek først, om målingen viser det, spilleren ser.
