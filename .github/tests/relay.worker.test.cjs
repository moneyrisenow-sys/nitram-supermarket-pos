// Tests for the callback relay (relay/mpesa-callback-relay/worker.js), run against the real worker file.
//
// LABEL: SIMULATED. The real worker code runs here in Node with a stand-in for Cloudflare's storage.
// Nothing here has been run on Cloudflare, and Safaricom has not sent anything to it.
//
//   node .github/tests/relay.worker.test.cjs
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'relay', 'mpesa-callback-relay', 'worker.js'), 'utf8');
let passes = 0, failures = 0;
const check = (label, ok, detail) => { if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); } };

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(k) { const v = map.get(k); return v === undefined ? null : v.value; },
    async put(k, value, opts) { map.set(k, { value, ttl: opts && opts.expirationTtl }); },
    async delete(k) { map.delete(k); },
    async list({ prefix, limit }) { const keys = [...map.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })); return { keys: keys.slice(0, limit), list_complete: keys.length <= limit }; },
  };
}
const PATH_TOKEN = 'p'.repeat(12) + 'A1'.repeat(8), POLL_TOKEN = 'q'.repeat(12) + 'B2'.repeat(8);
const callback = (id, code = 0, extra = {}) => JSON.stringify({ Body: { stkCallback: Object.assign({ MerchantRequestID: '29115-34620561-1', CheckoutRequestID: id, ResultCode: code, ResultDesc: code === 0 ? 'The service request is processed successfully.' : 'Request cancelled by user' }, code === 0 ? { CallbackMetadata: { Item: [{ Name: 'Amount', Value: 150 }, { Name: 'MpesaReceiptNumber', Value: 'NLJ7RT61SV' }, { Name: 'PhoneNumber', Value: 254711000001 }] } } : {}, extra) } });

(async () => {
  const worker = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
  const kv = fakeKv(), env = { PATH_TOKEN, POLL_TOKEN, CALLBACKS: kv };
  const call = (method, p, body, headers = {}) => worker.fetch(new Request('https://relay.test.example' + p, { method, body, headers }), env);
  const poll = { Authorization: 'Bearer ' + POLL_TOKEN };

  console.log('\nThe relay takes in what Safaricom sends and refuses everything else');
  let r = await call('POST', '/cb/' + PATH_TOKEN, callback('ws_CO_100'));
  check('a real-looking STK result with the right secret address is accepted', r.status === 200 && (await r.json()).ResultCode === 0);
  r = await call('POST', '/cb/wrong-token-' + 'x'.repeat(20), callback('ws_CO_101'));
  check('a wrong secret address is answered like an address that does not exist', r.status === 404);
  r = await call('POST', '/cb/' + PATH_TOKEN, 'not json');
  check('text that is not JSON is refused', r.status === 400);
  r = await call('POST', '/cb/' + PATH_TOKEN, JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: '../../x', MerchantRequestID: 'a-b-c-1', ResultCode: 0 } } }));
  check('a CheckoutRequestID with strange characters is refused', r.status === 400);
  r = await call('POST', '/cb/' + PATH_TOKEN, JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: 'ws_CO_102', MerchantRequestID: 'a-b-c-1', ResultCode: 'abc' } } }));
  check('a result code that is not a number is refused', r.status === 400);
  r = await call('POST', '/cb/' + PATH_TOKEN, 'x'.repeat(9000));
  check('a very large body is refused', r.status === 413);
  r = await call('GET', '/cb/' + PATH_TOKEN);
  check('only POST is allowed on the Safaricom address', r.status === 405);
  check('only the one good result is waiting', [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 1);

  console.log('\nThe same result sent again is kept once');
  for (let i = 0; i < 3; i++) await call('POST', '/cb/' + PATH_TOKEN, callback('ws_CO_100'));
  check('three more copies of the same text add nothing', [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 1);
  await call('POST', '/cb/' + PATH_TOKEN, callback('ws_CO_100', 0, { ResultDesc: 'different text' }));
  check('different text for the same request is kept as well (the till decides what it means)', [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 2);
  check('results wait for 14 days at most', [...kv.map.entries()].filter(([k]) => k.startsWith('cb:')).every(([, v]) => v.ttl === 14 * 24 * 3600));

  console.log('\nOnly the till can collect results');
  r = await call('GET', '/pending');
  check('no password: not found', r.status === 404);
  r = await call('GET', '/pending', undefined, { Authorization: 'Bearer ' + PATH_TOKEN });
  check('the Safaricom address secret does not open the collection side', r.status === 404);
  r = await call('GET', '/pending', undefined, poll);
  let data = await r.json();
  check('the till password lists what is waiting, oldest first, with the original text', r.status === 200 && data.items.length === 2 && data.items.every(i => i.checkoutId === 'ws_CO_100' && JSON.parse(i.body).Body.stkCallback.CheckoutRequestID === 'ws_CO_100'), data);
  check('the answer is never cached', r.headers.get('Cache-Control') === 'no-store');
  r = await call('GET', '/status', undefined, poll);
  data = await r.json();
  check('status says what is waiting and does not claim anything about payments', data.ok === true && data.waiting === 2 && !('paid' in data));

  console.log('\nCollected results are removed only when the till says so');
  r = await call('GET', '/pending', undefined, poll);
  const ids = (await r.json()).items.map(i => i.id);
  check('collecting alone removes nothing', [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 2);
  r = await call('POST', '/ack', JSON.stringify({ ids: ['not-a-result'] }), poll);
  check('an acknowledgement for something that is not a result is refused', r.status === 400);
  r = await call('POST', '/ack', JSON.stringify({ ids }), { ...poll });
  check('acknowledging removes them', r.status === 200 && (await r.json()).deleted === 2 && [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 0);
  await call('POST', '/cb/' + PATH_TOKEN, callback('ws_CO_100'));
  check('a late copy of a result that was already collected is not queued again (the till has handled it)', [...kv.map.keys()].filter(k => k.startsWith('cb:')).length === 0);
  r = await call('POST', '/ack', JSON.stringify({ ids }));
  check('acknowledging needs the till password', r.status === 404);

  console.log('\nSettings that are missing or weak never let anyone in');
  const weak = { PATH_TOKEN: 'short', POLL_TOKEN: undefined, CALLBACKS: kv };
  r = await worker.fetch(new Request('https://relay.test.example/cb/short', { method: 'POST', body: callback('ws_CO_103') }), weak);
  check('a short secret is never accepted, even when it matches', r.status === 404);
  r = await worker.fetch(new Request('https://relay.test.example/pending', { headers: { Authorization: 'Bearer undefined' } }), weak);
  check('a missing poll password never matches', r.status === 404);
  r = await call('GET', '/anything-else');
  check('every other address is not found', r.status === 404);

  console.log('\nNothing sensitive leaks');
  const failing = { PATH_TOKEN, POLL_TOKEN, CALLBACKS: { get: async () => { throw new Error('storage down ' + PATH_TOKEN); }, put: async () => { throw new Error('x'); }, delete: async () => {}, list: async () => ({ keys: [], list_complete: true }) } };
  r = await worker.fetch(new Request('https://relay.test.example/cb/' + PATH_TOKEN, { method: 'POST', body: callback('ws_CO_104') }), failing);
  const text = await r.text();
  check('a storage failure gives a plain error without the secret', r.status === 500 && !text.includes(PATH_TOKEN) && !text.includes('storage down'), text);
  check('the worker file contains no secret values and writes no logs', !/console\./.test(source) && !/[A-Za-z0-9]{40,}/.test(source.replace(/\/\/.*$/gm, '')));

  console.log(`\n${passes} checks passed, ${failures} failed.`);
  process.exit(failures ? 1 : 0);
})();
