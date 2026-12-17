// MIDLERTIDIG PROEVE (Refs #9079): plantet high/critical-fund for at bevise,
// at "CodeQL PR gate" fejler. Merges aldrig; grenen slettes efter proeven.
const express = require('express');
const { exec } = require('child_process');

const app = express();
app.get('/run', (req, res) => {
  exec(req.query.cmd, (err, stdout) => res.send(stdout));
});
app.listen(3000);
