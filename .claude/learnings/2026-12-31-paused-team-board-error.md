# Bestyrelsens læseruter under holdpause

- Den samme 403 dækkede både pause og almindeligt afslag. Klienten fortsatte til reservesiden, som viste en fejl med genforsøg.
- Giv forventede afslag en stabil fejlkode. Tjek den før fallback eller næste læsekald, og stop automatisk genhentning, når pausen er kendt.
- Prøv både visningen og antallet af læsekald. Dæk også serverfejl, netværksfejl og en 403 uden pausekoden.
