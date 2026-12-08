# #8900 Scouting free agents

The scouting report built per-type projections whenever it had a potential estimate and sufficient ability data. When a free rider last belonged to a parked team, that could present a flat recent trend as a meaningful forecast.

The report now checks the last ownership event and that former team's current parking marker before loading the projection. It retains the estimate and explains the omission. The classification follows current parking state because the marker is cleared on comeback and the existing ownership history does not record parking intervals.

**Superseded 3/12 (#9106):** The owner chose direction B. Free agents always get potential per rider type from the scout estimate, so the parked-team branch was removed. A review also found it read the team's parking state now, not at release time.
