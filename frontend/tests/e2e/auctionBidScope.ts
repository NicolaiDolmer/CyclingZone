// #9011: Auktioner er én DataTable. Computer: byd-blokken staar i raekken.
// Telefon (<=640px, samme graense som DataTable): raekken har ··· der aabner
// bundarket med budgivningen. Hjaelperen giver det sted, hvor Byd-knappen og
// bud-feedback findes.
import type { Locator, Page } from "@playwright/test";

export function isPhoneViewport(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) <= 640;
}

export async function openAuctionBidScope(page: Page, auctionId: string): Promise<Locator> {
  const row = page.locator(`[data-auction-row="${auctionId}"]`).filter({ visible: true });
  if (!isPhoneViewport(page)) {
    // Smal tabel (fx 1280 px med live-feed): byd-feltet er gemt i rækken, og
    // der bydes via ··· som på telefonen.
    await row.getByTestId(`auction-more-${auctionId}`).waitFor();
    if (await row.getByRole("button", { name: /^(Byd|Bid|Hæv|Raise)$/ }).isVisible()) return row;
  }
  await row.getByTestId(`auction-more-${auctionId}`).click();
  return page.getByTestId("auction-sheet");
}

// Autobud og besked ligger i arket på begge skærme: computeren har også ···
// i byd-blokken (#9011).
export async function openAuctionSheet(page: Page, auctionId: string): Promise<Locator> {
  const row = page.locator(`[data-auction-row="${auctionId}"]`).filter({ visible: true });
  await row.getByTestId(`auction-more-${auctionId}`).click();
  return page.getByTestId("auction-sheet");
}
