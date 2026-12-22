# Ungdomsløb overlappede, og rapporten sagde nul (#9164)

**Symptom:** I sæson 6 kørte flere ungdomsløb i samme trup på samme datoer, og nogle etapeløb havde datoer uden etape. Tørkørslen viste 0 overlap.

**Rodårsag:** To fejl dækkede over hinanden. Udvælgelsen (`overlapShare`) talte kun løbsdage med en etape, så et løb kunne lægges ind i et andet løbs hul. Og `buildSquadTierPlan` skrev `overlapDays: 0` som fast tal i stedet for at måle.

**Rettelse:** Fra sæson 7 er programmet navngivet løb for løb. `measureYouthCalendar` måler de færdige rækker over hele løbets periode i dansk tid, og et overlap, et hul eller et manglende løb stopper før første række skrives.

**Lær af det:** Et tal i en rapport skal måles på det, der skrives, aldrig sættes fast, fordi "det kan ikke ske". Og en periode-binding (rytteren er optaget fra første til sidste etape) skal måles som en periode, ikke som en liste af etaper.
