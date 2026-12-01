# Windows-timeout i boelgens CIM-probe

To lokale Windows-koersler stoppede med 6 og 4 fejl i boelge- og recovery-tests (#8986). De direkte fejl var PowerShell ETIMEDOUT. Recovery-testene brugte temp-markoerer, og en ny baseline bestod med den faelles markoer til stede. Ubuntu kører ikke de Windows-specifikke CIM-kald.

En Node-timeout naar ikke PowerShells CimException-handler. Proben genbruger nu den begraensede retry ved ETIMEDOUT. Hvis alle forsoeg fejler, returneres en sikker fejl, og ukendt procestilstand kan stadig ikke frigive laasen.

Regressionsprøver injicerer en forbigaaende timeout og tre vedvarende timeouts. Deres resultat skal laeses sammen med de rigtige Windows-boelgeprøver.

Den fulde Windows-retest fand ogsaa en separat race i #5562-testen: laaseholderen slap efter et fast antal sekunder, og den korte kalder kunne derfor naa at faa laasen paa en presset maskine. Testen signalerer nu frigivelse efter observerede retry-forsoeg.
