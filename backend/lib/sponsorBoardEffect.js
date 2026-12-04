// #7928 (ejer 4/12, W1) · Bestyrelsens tillæg på sponsorens garanti.
//
// Sæsonstartens kontrakt-udbetaling (economyEngine.processSeasonStart →
// buildSponsorMetadata) bærer kontraktens eget beløb i `metadata.params.base` og
// modifieren i `metadata.params.modifier`. Tillægget er udbetalingen minus
// kontraktbeløbet. Bruges af Boardroom-payloaden og sæsonskifte-previewet;
// frontendens deriveBoardSponsorEffect (sponsorPayments.js) følger samme regel.
/**
 * #7928 · Bestyrelsens tillæg (eller fradrag) på sæsonstartens sponsorudbetaling.
 * Samme regel som frontendens deriveBoardSponsorEffect (sponsorPayments.js):
 * kun kontrakt-rækker (`tx.sponsor.seasonStartContract*`) med `params.base`.
 *
 * @returns {{ seasonNumber: number|null, contractBase: number, paid: number, bonus: number, pct: number } | null}
 */
export function summarizeBoardSponsorEffect(rows = [], seasonNumber = null) {
  let contractBase = 0;
  let paid = 0;
  let modifier = null;
  let found = false;
  for (const r of rows || []) {
    const code = r?.metadata?.code;
    const base = Number(r?.metadata?.params?.base);
    if (typeof code !== "string" || !code.startsWith("tx.sponsor.seasonStartContract")) continue;
    if (!Number.isFinite(base)) continue;
    found = true;
    contractBase += base;
    const amount = Number(r?.amount);
    paid += Number.isFinite(amount) ? amount : 0;
    const m = Number(r?.metadata?.params?.modifier);
    if (Number.isFinite(m)) modifier = m;
  }
  if (!found) return null;
  const bonus = paid - contractBase;
  const pct = modifier != null
    ? Math.round((modifier - 1) * 100)
    : contractBase > 0 ? Math.round((bonus / contractBase) * 100) : 0;
  return { seasonNumber, contractBase, paid, bonus, pct };
}
