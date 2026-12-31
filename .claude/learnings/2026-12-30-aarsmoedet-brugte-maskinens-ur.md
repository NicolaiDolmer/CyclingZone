# Årsmødet åbnede efter maskinens ur i en simuleret prøve af sæsonskiftet (#9954)

**Hvad skete der?** Prøven af sæsonskiftet kører i en simuleret tid. Alligevel fik årsmødet start og frist efter
computerens eget ur. Spillerne var ikke ramt, for driften kører altid på det rigtige ur.

**Root cause:** Trinnet, der åbner mødet (#9954), fik ikke skiftets ur med. De andre trin i skiftet gør.
Prøven krævede kun, at starttidspunktet fandtes, ikke hvornår det var.

**Fix:** Skiftet sender sit ur med til trinnet. Uden et indsat ur er intet ændret.

**Forhindret-fremover:** Prøven kræver nu, at start og frist ligger i den simulerede tid. Den fejlede før rettelsen.

**Læring:** Et nyt trin i skiftet skal bruge skiftets ur, og prøven skal tjekke selve tidspunktet (AGENTS regel 16).
