# Låst rytter mistede sin plads i dagens løb (#9499)

- **Symptom:** En manager trykkede "Træn nu", flyttede en udtaget rytter til en anden trup og tilbage. Rytteren var ude af dagens løb og kunne ikke sættes ind. Holdet kom under seks ryttere.
- **Årsag:** Låsen blev kun håndhævet i udtagelsen (#6139). Flytning og fyring sletter tilmeldinger ad deres egne veje og kendte ikke låsen.
- **Hvorfor ikke fanget:** Reglen stod i YOUTH_RULES ("ændrer ikke dagens udtagelse"), men ingen test holdt den op mod de veje, der sletter tilmeldinger.
- **Rettelse:** Én vagt (`lockedRiderRace9499.js`), som alle flytte- og fyringsruter spørger. En mistet plads kan tages igen i det løb, rytteren stod i ved trykket.
- **Forebyggelse:** En test kræver vagten på hver rute. En ny regel om en lås skal afprøves mod alle skrivere af `race_entries`, ikke kun skærmen, hvor låsen vises. Salg før start er #9500.
