# Rytterportrætter · v3-studie til #5113

Værktøjet genskaber lav-poly-sporet fra v3 (26/11) som én GLB pr. rytter. Ejerens [valg 3/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7382951344) og [brief 8/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7515712615) gælder for prøverne. Datasættet omfatter fiktive ryttere, trøjer og sponsorer. Landepaletterne er kuraterede visuelle prøver med overlap på tværs af lande.

## Genskab prøverne

Brug Node 24, et frontend-lockfile-cache med `playwright`, `sharp` og `flag-icons`, Microsoft Edge og Blender 4.5 LTS med et understøttet GPU-kort. Brug v3's `vendor/` fra OneDrive, som indeholder de tre Three.js r187-moduler. Renderingen sker i Cycles med kun den valgte GPU-backend aktiv. Browseren eksporterer GLB lokalt via Playwright. Sharp koder AVIF og samler kontaktarkene.

Fra repoets rod sættes `$vendor`, `$nodeModules` (stien til den faktiske `node_modules`-mappe), `$blender` (stien til blender.exe) og `$out` (en ny mappe uden for git).

```powershell
node --test scripts/portrait-study/study.test.mjs
pwsh -File scripts/verify-lock.ps1 -Max 2 -- node scripts/portrait-study/export-models.mjs --vendor-dir $vendor --node-modules $nodeModules --out $out
pwsh -File scripts/verify-lock.ps1 -Max 2 -- $blender --background --factory-startup --python-exit-code 1 --python scripts/portrait-study/render.py -- --out $out
pwsh -File scripts/verify-lock.ps1 -Max 2 -- node scripts/portrait-study/package-study.mjs --node-modules $nodeModules --out $out
```

Til en GPU-prøve køres de første to trin med `--count 4` på eksporten og en separat outputmappe. Standardbackend er OptiX, og `render.py --backend` kan vælge CUDA, HIP, Metal eller oneAPI. Brug en ny outputmappe ved gentagelse for at undgå blanding af kørsler.

Output indeholder `models/`, `portraits/`, `avatars/`, to PNG-kontaktark, metadata, QA og GPU-måling. Mappen `render-png/` rummer de mellemliggende GPU-frames. GPU-prøverne er før implementering af rig/animering, livery-editor og automatiske opdateringer i separate issues #5118/#5119. Ingen patch note, da arbejdet alene er privat designprøve og offline værktøj.
