// NITRAM M-Pesa callback relay (a Cloudflare Worker).
//
// What it does: Safaricom reports the result of every STK push to a public https address. This
// small worker is that address. It checks that what arrives looks like a real STK result, keeps it,
// and hands it to the NITRAM till when the till asks. It never talks to Safaricom, never holds the
// Consumer key, Consumer secret or Passkey, and never decides whether a sale is paid. The till
// always double-checks with Safaricom itself.
//
// Settings (set in Cloudflare, never written in this file):
//   PATH_TOKEN   secret that is part of the address Safaricom posts to:  /cb/<PATH_TOKEN>
//   POLL_TOKEN   secret the till sends to collect results:              Authorization: Bearer <POLL_TOKEN>
//   CALLBACKS    a KV namespace where results wait until the till collects them
//
// Daraja does not sign its callbacks, so the secret address is the first protection and the till's
// own check with Safaricom is the second. See README.md.

const KEEP_SECONDS = 14 * 24 * 3600;       // a result waits up to 14 days for the till to collect it
const MAX_BODY = 8192;                      // real STK results are well under 2 KB
const PAGE = 50;
const ID_OK = /^[A-Za-z0-9_\-]{6,100}$/;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const notFound = () => json(404, { error: 'not found' });

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Compares two secrets without stopping at the first different character.
async function sameSecret(given, expected) {
  if (typeof expected !== 'string' || expected.length < 24) return false;   // a missing or weak setting never matches
  const a = await sha256Hex(String(given || '')), b = await sha256Hex(expected);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function authorised(request, env) {
  const header = request.headers.get('Authorization') || '';
  return header.startsWith('Bearer ') && sameSecret(header.slice(7), env.POLL_TOKEN);
}

// The shape Safaricom documents for the STK push result.
function readStkResult(text) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  const cb = data && data.Body && data.Body.stkCallback;
  if (!cb || typeof cb !== 'object') return null;
  if (typeof cb.CheckoutRequestID !== 'string' || !ID_OK.test(cb.CheckoutRequestID)) return null;
  if (typeof cb.MerchantRequestID !== 'string' || !/^[A-Za-z0-9_\-]{4,100}$/.test(cb.MerchantRequestID)) return null;
  const code = typeof cb.ResultCode === 'string' && /^-?\d{1,6}$/.test(cb.ResultCode) ? Number(cb.ResultCode) : cb.ResultCode;
  if (!Number.isInteger(code)) return null;
  return { checkoutId: cb.CheckoutRequestID, resultCode: code };
}

async function receive(request, env) {
  const text = await request.text();
  if (text.length > MAX_BODY) return json(413, { ResultCode: 1, ResultDesc: 'Too large' });
  const result = readStkResult(text);
  if (!result) return json(400, { ResultCode: 1, ResultDesc: 'Not an STK result' });
  const hash = (await sha256Hex(text)).slice(0, 24);
  const seen = `seen:${result.checkoutId}:${hash}`;
  // Safaricom may deliver the same result more than once. The same text is kept once.
  if (await env.CALLBACKS.get(seen) === null) {
    const receivedAt = new Date().toISOString();
    const id = `cb:${receivedAt}:${result.checkoutId}:${hash}`;
    await env.CALLBACKS.put(id, JSON.stringify({ receivedAt, checkoutId: result.checkoutId, body: text }), { expirationTtl: KEEP_SECONDS });
    await env.CALLBACKS.put(seen, '1', { expirationTtl: KEEP_SECONDS });
  }
  return json(200, { ResultCode: 0, ResultDesc: 'Accepted' });
}

async function pending(env) {
  const list = await env.CALLBACKS.list({ prefix: 'cb:', limit: PAGE });
  const items = [];
  for (const key of list.keys) {
    const raw = await env.CALLBACKS.get(key.name);
    if (raw === null) continue;
    let held; try { held = JSON.parse(raw); } catch { continue; }
    items.push({ id: key.name, receivedAt: held.receivedAt, checkoutId: held.checkoutId, body: held.body });
  }
  return { items, more: !list.list_complete };
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path.startsWith('/cb/')) {
        if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
        if (!(await sameSecret(path.slice(4), env.PATH_TOKEN))) return notFound();   // same answer as any unknown address
        return await receive(request, env);
      }
      if (path === '/pending' || path === '/ack' || path === '/status') {
        if (!(await authorised(request, env))) return notFound();
        if (path === '/pending') { if (request.method !== 'GET') return json(405, { error: 'method not allowed' }); return json(200, await pending(env)); }
        if (path === '/status') { if (request.method !== 'GET') return json(405, { error: 'method not allowed' }); const p = await pending(env); return json(200, { ok: true, service: 'nitram-callback-relay', waiting: p.items.length, more: p.more }); }
        if (request.method !== 'POST') return json(405, { error: 'method not allowed' });
        let body; try { body = JSON.parse(await request.text()); } catch { return json(400, { error: 'bad request' }); }
        const ids = body && Array.isArray(body.ids) ? body.ids : null;
        if (!ids || ids.length > PAGE || ids.some(id => typeof id !== 'string' || !id.startsWith('cb:') || id.length > 300)) return json(400, { error: 'bad request' });
        for (const id of ids) await env.CALLBACKS.delete(id);
        return json(200, { deleted: ids.length });
      }
      return notFound();
    } catch {
      // Nothing about the request is written to any log.
      return json(500, { error: 'relay error' });
    }
  },
};
