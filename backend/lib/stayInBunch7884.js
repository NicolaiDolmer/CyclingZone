// #7884: feltet paa rytterens raekke i race_team_orders for "Bliv i feltet". Kun `true` gemmes; uden feltet
// vaelger rytteren selv. Eget modul, saa ordre-API'et og motoren laeser samme felt.
import { planHasLongAttack7884 } from "./tacticAttackTrigger7884.js";

export const STAY_IN_BUNCH_7884_FIELD = "stay_in_bunch_7884";

/** Feltet, som det gemmes. Et angreb fra et bestemt sted er et udtrykkeligt valg og vinder. */
export const stayInBunch7884Saved = (rider) => (rider?.[STAY_IN_BUNCH_7884_FIELD] === true && !planHasLongAttack7884(rider.plan) ? { [STAY_IN_BUNCH_7884_FIELD]: true } : {});
