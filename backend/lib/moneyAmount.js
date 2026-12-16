// Faelles validering af pengebeloeb fra req.body (#9409, Sentry CYCLINGZONE-BZ).
//
// Alle beloebskolonner i markedet er Postgres `integer` (maks 2.147.483.647):
// transfer_offers.offer_amount/counter_amount, transfer_listings.asking_price,
// auctions.current_price, auction_proxy_bids.max_amount, swap_offers.cash_adjustment/
// counter_cash. Et beloeb over graensen blev tidligere sendt raat til databasen og
// kom tilbage som fejl 22003 og en uhaandteret 500. Her afvises det som en 400
// med errorCode, foer nogen skrivning.
//
// Graensen ligger med vilje under int4-maks, saa et beloeb plus et tillaeg
// (minimumsbud, gebyr) heller ikke kan loebe over.

export const MAX_MONEY_AMOUNT = 2_000_000_000;

export const AMOUNT_TOO_LARGE_CODE = "amount_too_large";

/** 400-svaret for et beloeb over graensen. Samme form i alle ruter. */
export function amountTooLargeBody(max = MAX_MONEY_AMOUNT) {
  return {
    error: `The amount is too large. The maximum is ${max.toLocaleString("en-US")} CZ$`,
    errorCode: AMOUNT_TOO_LARGE_CODE,
    errorParams: { max },
  };
}

/** Ren regel: er et allerede tal-konverteret beloeb uden for graensen (begge fortegn)? */
export function isMoneyAmountTooLarge(value, max = MAX_MONEY_AMOUNT) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) > max;
}

/**
 * Parser et raat beloeb til et heltal inden for [min, max].
 *
 * Accepterer et heltal eller en streng med kun cifre (valgfrit minus). Decimaler,
 * tekst, tomme vaerdier, booleans og objekter afvises, i stedet for at blive
 * afkortet stiltiende.
 *
 * @param {unknown} raw
 * @param {{ min?: number, max?: number }} [options] min er 1 som standard; brug
 *   et negativt min til beloeb med fortegn (kontantdelen i en byttehandel).
 * @returns {{ ok: true, value: number } | { ok: false, code: "invalid" | "too_large" }}
 */
export function parseMoneyAmount(raw, { min = 1, max = MAX_MONEY_AMOUNT } = {}) {
  let value;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return { ok: false, code: "invalid" };
  }
  if (!Number.isFinite(value) || !Number.isInteger(value)) return { ok: false, code: "invalid" };
  if (value > max) return { ok: false, code: "too_large" };
  if (value < min) return { ok: false, code: min < 0 ? "too_large" : "invalid" };
  return { ok: true, value };
}

/**
 * Rute-venlig udgave: giver enten det parsede beloeb eller et faerdigt 400-svar.
 *
 * @param {unknown} raw
 * @param {{ invalidBody: { error: string, errorCode: string }, min?: number, max?: number }} options
 * @returns {{ value: number, issue: null } | { value: null, issue: { status: 400, body: object } }}
 */
export function readMoneyAmount(raw, { invalidBody, min = 1, max = MAX_MONEY_AMOUNT }) {
  const parsed = parseMoneyAmount(raw, { min, max });
  if (parsed.ok) return { value: parsed.value, issue: null };
  return {
    value: null,
    issue: { status: 400, body: parsed.code === "too_large" ? amountTooLargeBody(max) : invalidBody },
  };
}
