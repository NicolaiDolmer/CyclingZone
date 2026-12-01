# Growth snapshots need an explicit UTC close (#8975)

The previous job used a startup-relative 24-hour timer and called the snapshot RPC for the current day only. A partial daytime calculation could become the permanent historical row. Set the schedule against the UTC clock, pass explicit dates, and check the stored calculation timestamp against the end of the calendar day. The regression test fixes the clock on both sides of midnight.

A later calculation can recover timestamped events still present in storage. The mutable presence timestamp cannot reconstruct older presence-only visits. Preserve legacy rows and assess their coverage separately before authorizing a backfill.
