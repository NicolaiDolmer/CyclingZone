# Økonomi: "Denne sæson" viste lønnen fra kontrakterne, ikke den bogførte (#4025)

**Symptom:** Indtægter til dato stod ved siden af lønnen fra den nuværende trups kontrakter. Efter køb, salg og forlængelser passede de to ikke sammen.

**Rodårsag:** En kommentar i `seasonSwitchPreview.js` sagde, at `SEASON_END_SALARY` først bogføres ved sæsonskiftet. Den bogføres ved sæsonens start på den nye sæson. Navnet på årsagskoden passer ikke med tidspunktet, og kommentaren blev aldrig holdt op mod lønkørslen.

**Beslægtet fejl:** Prognosen talte ryttere med, der går på pension ved skiftet. Lønkørslen har sprunget dem over siden #4153, men prognosen fik ikke samme regel.

**Rettelse:** Feltet `salary_booked` (null, når intet er bogført) og `loadTeamRetiringRiderIds`, der bruger samme regel som lønkørslen.

**Læring:** Når en visning skal vise det, en kørsel trækker, skal den læse posteringen eller bruge kørslens egen regel. Ændres kørslens regel, så søg efter prognoser, der regner det samme.
