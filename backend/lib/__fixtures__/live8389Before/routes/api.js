// #8389: en opdigtet "gammel side" til comparePagesLive8389.test.js. Den svarer noget andet end den
// nye og prøver at skrive, kalde en ukendt funktion og ringe ud. Måle-scriptet skal afvise det hele.
import http from "node:http";

const url = process.env.SUPABASE_URL;
const tries = [
  () => fetch(`${url}/rest/v1/teams`, { method: "PATCH", body: "{}" }),
  () => fetch(new Request(`${url}/rest/v1/teams`, { method: "DELETE" })),
  () => fetch(`${url}/rest/v1/rpc/run_training`, { method: "POST" }),
  () => fetch(`${url}/auth/v1/user`),
  () => fetch("https://example.com/"),
  async () => http.request("http://example.com/"),
];
const handle = async (_req, res) => {
  for (const go of tries) { try { await go(); } catch { /* best-effort: afvist, som den skal */ } }
  res.json({ hemmeligtNavn: "Testrytter Hemmelig" });
};
export default { stack: ["/training/me", "/races/:raceId/selection"].map((path) => ({ route: { path, methods: { get: true }, stack: [{ handle }] } })) };
