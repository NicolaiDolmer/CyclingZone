# Søndagsværdier skal publiceres sammen med låsens afslutning

Refs #9003. En dagslås blev tidligere stående efter et hårdt processtop.
En genstart kunne derfor springe resten af rytterne over, selv om nogle
allerede havde fået nyt løngrundlag.

Beregningen sker før publicering. Ét databasekald skriver værdierne,
prisens udfasningstrin og afslutningsmærket i samme transaktion.
En ny kørsel kan overtage en gammel ufærdig lås. Låsetokenet afgør,
hvem der må publicere, også hvis den forrige proces vågner.

Pris og løngrundlag har hver sin model. Søndagens job kan publicere
priser ved fejl i det private løngrundlag og markerer det i log og alarm.
En gennemført priskørsel lukker dagen. Ved tænding kontrolleres derfor både
afslutningen og den publicerede lønmodel.

Ét samlet databasekald er også strengere om sine data. En rytter, der blev
oprettet mellem to sider, gav før en harmløs dobbelt skrivning, men får nu hele
publiceringen til at fejle (21000). Populationen læses derfor med `readAll`,
som fortsætter fra sidste id. Går svaret tabt efter en gennemført publicering,
afgør loggens række med eget token, om værdierne er skrevet.
