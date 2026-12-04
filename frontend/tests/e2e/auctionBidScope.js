// #9011: Auktioner er én DataTable. Computer: byd-blokken staar i raekken.
// Telefon (<=640px, samme graense som DataTable): raekken har ··· der aabner
// bundarket med budgivningen. Hjaelperen giver det sted, hvor Byd-knappen og
// bud-feedback findes.
export function isPhoneViewport(page) {
  return (page.viewportSize()?.width ?? 1280) <= 640;
}

export async function openAuctionBidScope(page, auctionId) {
  const row = page.locator(`[data-auction-row="${auctionId}"]`).filter({ visible: true });
  if (!isPhoneViewport(page)) return row;
  await row.getByTestId(`auction-more-${auctionId}`).click();
  return page.getByTestId("auction-sheet");
}

// Autobud og besked ligger i arket på begge skærme: computeren har også ···
// i byd-blokken (#9011).
export async function openAuctionSheet(page, auctionId) {
  const row = page.locator(`[data-auction-row="${auctionId}"]`).filter({ visible: true });
  await row.getByTestId(`auction-more-${auctionId}`).click();
  return page.getByTestId("auction-sheet");
}
