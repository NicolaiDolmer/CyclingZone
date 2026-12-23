// Waits until the local API has read the database's tables and functions (it answers 503 until then).
const deadline = performance.now() + 180_000;
let ready = false;
while (!ready && performance.now() < deadline) {
  try {
    const response = await fetch('http://127.0.0.1:3000/rehearsal_ready?limit=1', {
      headers: { Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}` } });
    await response.arrayBuffer();
    ready = response.status !== 503;
  } catch { /* not listening yet */ }
  if (!ready) await new Promise((resolve) => setTimeout(resolve, 500));
}
process.exit(ready ? 0 : 1);
