# Bonustilbud besvaret midt i sæsonskiftet (#9744)

To huller, fundet i kontrollen af #9714, før nogen meldte dem:

- Accept slog den aktive sæson op med `maybeSingle()`. Under skiftet kan to
  sæsoner være aktive, og så svarede opslaget med en fejl.
- Skiftet stemplede kun aktive tilbud med den nye sæson. Et tilbud, der blev
  besvaret lige før, stod uden sæson og talte ikke med i "højst ét pr. sæson".
  Det var sket ved to tidligere skift.

- Brug `loadSingleActiveSeason`, aldrig `status = active` med `maybeSingle()`.
- Et efterfølgende stempel skal også se de rækker, spilleren har nået at afgøre.
  Afgræns med den afsluttede sæsons start, så gammel historik ikke ændres.
