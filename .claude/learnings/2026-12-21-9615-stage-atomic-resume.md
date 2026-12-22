# #9615 · Resultat uden løbsfilm

Etapeafviklingen gemte resultat og tæller i én transaktion. Først bagefter fik scheduleren besked om, hvilken etape der skulle genoptages. Et nedbrud mellem de to skrivninger efterlod intet signal om den manglende tidslinje.

Den slukkede vej i regressionstesten fastholder fejlen. Den nye vej gemmer skrivemarkøren med resultatet. Kun den afvikling, der vandt etapelåsen, må ændre markøren. En afvist markør ruller hele resultatet tilbage. Historiske huller kræver særskilt vurdering.

Prøv altid afbrydelsen lige efter databasekaldet, før første efterfølgende skrivning. Sammenlign genlæste resultatrækker, hændelser og positionsspor med uafbrudt afvikling på både mellem- og sidste etape. Prøven ligger i `backend/lib/riderTrack8737.pglite.test.js`.
