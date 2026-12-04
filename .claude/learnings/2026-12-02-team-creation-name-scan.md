# Holdoprettelse ventede på to navnelæsninger

Refs #8945.

Både starttruppen og det første akademikuld læste alle rytternavne sekventielt. Oprettelsen ventede på hver side og derefter på den næste komplette scanning.

De to opslag i holdets bootstrap bruger nu adskilte UUID-intervaller med keyset-paginering. Begge trin læser stadig hele navnegrundlaget på deres hidtidige plads i forløbet. Den anden læsning kan dermed tage højde for de startryttere, som lige er gemt. Navne foldes stadig med den fælles regel i RIDER_GENERATION §2.

En tidlig parallel OFFSET-udgave kunne overse eksisterende navne, når data flyttede sig over en sidegrænse. Regressionstesten reproducerer dette for en sletning før næste side og sikrer, at navne på begge sider af UUID-grænserne indgår. [Måling og afgrænsning](https://github.com/NicolaiDolmer/CyclingZone/issues/8945)
