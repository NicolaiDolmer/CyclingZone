# Én løbsdag, én brug: værnet bygget om (#9248, fra #9323)

- **Problem:** Intet i databasen forhindrede træning og løb på samme løbsdag for samme rytter. Værnet fra #9231 gælder pr. dato og ser ikke senere etaper, flyttede etaper eller selve starten.
- **Målt først:** Ingen rytter har fået begge dele siden 8/12. Værnet forebygger, det reparerer ikke, og derfor kan det vente på et roligt tidspunkt.
- **Fejl i den første udgave (#9323):** Når trykket kun tager felterne før etapen, mangler felterne efter den en kvittering. Læserne af den foreløbige dato så det som en afbrudt dag, så træningen før etapen ikke talte med ved starten. Prøverne så kun på kvitteringerne, ikke på det tal, løbet læser.
- **Rettelse:** Felter, der venter på en etape, har deres egen regel (`waitsForEarlierStage`), og prøven sammenligner trykkets tal med startens.
- **Forebyggelse:** Ændres rækkefølgen af en afregning, skal alle læsere af den halvfærdige dato prøves, ikke kun skriveren. Adfærd, der skifter ved en kontakt, stemples på datoen, så et skift midt på dagen ikke blander to regler.
