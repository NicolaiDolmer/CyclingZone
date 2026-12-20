// #6584 · Play-appen sælger ikke CZ Pro (ejer 16/12), så serveren afviser et købskald derfra.
//
// Klienten sender X-CZ-Client: play-app, når den kører i Play-appen (frontend/src/pwa/playApp.ts).
// Det er IKKE en sikkerhedsgrænse: headeren kan udelades. Den er det sidste lag bag en app, der
// hverken viser knapper eller sider om køb. Uden headeren (nettet) er svaret uændret.
//
// Opsigelse (/billing/portal) er ikke et køb og afvises ikke.
import type { NextFunction, Request, Response } from "express";

export const PLAY_APP_HEADER = "x-cz-client";
export const PLAY_APP_HEADER_VALUE = "play-app";

export function rejectPlayAppPurchase(req: Request, res: Response, next: NextFunction): void {
  if (req.headers[PLAY_APP_HEADER] === PLAY_APP_HEADER_VALUE) {
    // Uden tekst og kode: ingen flade i appen viser svaret.
    res.status(403).end();
    return;
  }
  next();
}
