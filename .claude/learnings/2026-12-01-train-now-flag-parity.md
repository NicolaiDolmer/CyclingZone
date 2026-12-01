# Train now flag response accepted a boolean stage (#8959)

The player flag API used the general stage evaluator, which accepts legacy boolean true.
The Train now press path and the database guards accept exact string stages for instant
training and its bonus. A boolean value could therefore advertise behavior the press
would not provide.

The API now uses the press path's evaluator for both switches. The regression matrix
covers normal and beta viewers, including the legacy boolean and missing flag rows.
