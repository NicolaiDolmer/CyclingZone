# Blender-prototype med ét gemt genom

Dette er den afgrænsede offline prøve fra [ejerbeslutningen](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7518269441) og [briefen](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7518313576). [#5117](https://github.com/NicolaiDolmer/CyclingZone/issues/5117) ejer kontrakten for et gemt genom. Figuren er fiktiv og får sin kropstype fra genomet. Prøven validerer en buste og dækker heller ikke rigging eller fuldkrops-LOD.

## Kørsel

Brug Blender 5.3.0, Edge/Chromium, Node 24, det cachede frontend-miljø med Playwright og Sharp samt en værktøjsmappe med Three.js 0.187.0, esbuild 0.28.1 og den native gltfpack 1.3. Sæt `BLENDER_USER_RESOURCES` til en isoleret Blender-profil med MPFB installeret i `user_default` og systempakken i extensionens private `data`-mappe. Kør fra repoets rod. Vælg en ny `$out` uden for Git, og lad hver kommando afslutte før den næste.

```powershell
python -B scripts/blender-portrait/study_test.py
node scripts/blender-portrait/make-livery.mjs $out $modules
pwsh -File scripts/verify-lock.ps1 -Max 2 -- $blender --background --python-exit-code 1 --python scripts/blender-portrait/author.py -- --out $out
pwsh -File scripts/verify-lock.ps1 -Max 2 -- $blender --background --python-exit-code 1 --python scripts/blender-portrait/render.py -- --out $out
pwsh -File scripts/verify-lock.ps1 -Max 2 -- node scripts/blender-portrait/browser.mjs --out $out --tools $tools --modules $modules
pwsh -File scripts/verify-lock.ps1 -Max 2 -- node scripts/blender-portrait/package.mjs --out $out --modules $modules --gltfpack $gltfpack
```

Brug `--smoke` på Blender-rendereren og browserkørslen til to par i en separat outputmappe. Standardkørslen dækker 24 par. Blender afviser andre render-enheder end den aftalte RTX 5070 Ti via OptiX. Browseren registrerer den aktive backend efter initialisering og tager en eksplicit WebGL2-kontrol. Prototypekoden lukker sin egen Playwright-browser i `finally`.

## Hvad prøven måler

- Begge renderere bruger samme ukomprimerede GLB pr. livery, samme ortografiske kamera og samme to cel-funktioner. Chrome/Edge-screenshot og Blender Cycles har forskellige kanter på grund af sampling og farvebehandling. Sammenlign overlap og RGB-afvigelse i `målinger.json` og i kontaktarkene.
- AVIF leveres fra Three.js i 24, 40, 96 og 256 px. Browserens lazy gzip-måling gælder den isolerede renderer inkl. begge backends og GLTFLoader. GLB og AVIF måles separat. Profilens og den forenklede bustes Meshopt/KTX2-varianter er kompressionskandidater.
- Browseren har et fast canvas i den lokale måleside, og 3D-koden hentes ved initiering af prøvevisningen. Kontaktarkene bruger repoets designtokens. [Googles CWV-mål](https://web.dev/articles/vitals) kræver feltmålinger på en spillerflade; denne prøve måler GPU, filstørrelser og fixture-paritet. Der er ingen ændring i frontendens indlæsningsvej, tokens eller eksisterende assets.
- Prototypen har ingen spilændring og dermed ingen patch note. Hver livery kommer fra én SVG-skabelon og rendererens eneste identitetsinput er det gemte genom.

## Proveniens og licens

| Input | SHA-256 og vilkår |
|---|---|
| `add-on-mpfb-v2.0.18.zip` fra [Blender Extensions](https://extensions.blender.org/add-ons/mpfb/) | `c075b3e9b94b8e5556a5f03f4653602d02ea306de08126e8f55ed6dee28a2dad`. [MPFB](https://github.com/makehumancommunity/mpfb2/blob/v2.0.18/LICENSE.md): programkode GPLv3+, bundlet basemesh og morph targets CC0 1.0. |
| `makehuman_system_assets_cc0.zip` fra [MakeHuman-systemkataloget](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html), senest angivne pakkeopdatering 2023-07-17 | `b542127a8e25547c7c29c19f2d1d2adb9a664c80396ecd694095dbc8028a0107`. Lav-poly øjenmesh og brun øjentekstur er angivet som CC0. [MakeHuman-licens for kerneaktiver](https://static.makehumancommunity.org/about/license.html). |

Hår, hjelme, trøjer, prøvelogoer og styles i værktøjet er fremstillet til prototypen. Ingen MPFB-programkode eller binære tredjepartsfiler er kopieret ind i Git.
