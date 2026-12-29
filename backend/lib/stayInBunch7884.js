// #7884: feltet paa rytterens raekke i race_team_orders for "Bliv i feltet". Kun `true` gemmes; uden feltet
// vaelger rytteren selv. Eget modul uden importer, saa ordre-API'et og motoren laeser samme felt.
export const STAY_IN_BUNCH_7884_FIELD = "stay_in_bunch_7884";

/** Feltet, som det gemmes. Et angreb i planen er spillerens eget valg og vinder. */
export const stayInBunch7884Saved = (rider) => (rider?.[STAY_IN_BUNCH_7884_FIELD] === true && !(Array.isArray(rider.plan) && rider.plan.some((leg) => leg?.task === "attack")) ? { [STAY_IN_BUNCH_7884_FIELD]: true } : {});
