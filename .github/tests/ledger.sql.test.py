"""Tests for the payment and KRA ledger (ledger.sql).

LABEL: these run the real SQLite engine on the real SQL file, with a stand-in for the app. No
Safaricom, no KRA. They prove the database rules: no duplicate payments or invoice numbers, no
deletion, an append-only log, frozen invoice requests, and that a failed step leaves nothing behind.

    python3 .github/tests/ledger.sql.test.py
"""
import json, os, sqlite3, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SQL = open(os.path.join(HERE, '..', 'patches', 'foundation', 'ledger.sql'), encoding='utf-8').read()
NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

def sections():
    """Same rules as ledger_runner.rs."""
    out, name, buf = {}, None, []
    for line in SQL.split('\n'):
        t = line.strip()
        if t.startswith('-- op: ') or t == '-- schema':
            if name is not None: out[name] = buf
            name, buf = ('schema' if t == '-- schema' else t[7:]), []
            continue
        if name is not None: buf.append(line)
    if name is not None: out[name] = buf
    return out
SEC = sections()

def statements(op):
    stmts, cur = [], []
    for line in SEC[op]:
        t = line.strip()
        if t == ';;':
            if ''.join(cur).strip(): stmts.append('\n'.join(cur).strip())
            cur = []
        elif not t.startswith('--'):
            cur.append(line)
    if ''.join(cur).strip(): stmts.append('\n'.join(cur).strip())
    return stmts

def migrate(db):
    db.executescript('\n'.join(SEC['schema']))
    db.execute("INSERT OR IGNORE INTO ledger_schema(version,applied_at) VALUES(1,%s)" % NOW)
    db.commit()

def run(db, op, args):
    """One operation = one transaction; all or nothing."""
    text = json.dumps(args)
    stmts = [s.replace('{NOW}', NOW) for s in statements(op)]
    db.execute('BEGIN IMMEDIATE')
    try:
        bind = lambda s: (text,) if '?1' in s else ()   # same rule as ledger_runner.rs
        for s in stmts[:-1]: db.execute(s, bind(s))
        out = db.execute(stmts[-1], bind(stmts[-1])).fetchone()[0]
        db.execute('COMMIT')
        return json.loads(out)
    except Exception:
        db.execute('ROLLBACK')
        raise

def fresh():
    path = tempfile.mktemp(suffix='.sqlite3')
    db = sqlite3.connect(path, isolation_level=None)
    migrate(db)
    return db, path

passed = failed = 0
def check(name, cond, detail=''):
    global passed, failed
    if cond: passed += 1; print('  ok   ' + name)
    else: failed += 1; print('  FAIL ' + name + (' :: ' + str(detail) if detail else ''))

def raises(fn):
    try: fn(); return None
    except sqlite3.Error as e: return str(e)

def attempt(i=1, **extra):
    d = {'id': 'pa%d' % i, 'idem': 'idem-%d' % i, 'sale_ref': '00012%d' % i, 'data': {'amount': 500, 'phone': '254700000001'}}
    d.update(extra); return d

def invoice(ref, kind='sale', **extra):
    d = {'id': 'fd-' + ref, 'local_ref': ref, 'doc_type': kind, 'env': 'sandbox', 'bhf': '00',
         'data': {'request': {'invcNo': 0, 'items': [{'itemCd': 'KE2NTBA0000012', 'qty': 1, 'prc': 120.5}], 'totAmt': 120.5}}}
    d.update(extra); return d

print('SIMULATED: real SQLite, real ledger.sql, no Safaricom and no KRA')

print('Migration')
legacy = tempfile.mktemp(suffix='.sqlite3')
old = sqlite3.connect(legacy, isolation_level=None)
old.executescript("""CREATE TABLE pos_state(id INTEGER PRIMARY KEY CHECK(id=1), state_json TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE sync_outbox(id TEXT PRIMARY KEY, entity TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, synced_at TEXT);
CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
INSERT INTO schema_migrations VALUES(1,'2026-01-01 00:00:00');
INSERT INTO sync_outbox VALUES('x','sale','{}','2026-01-01',NULL);""")
state = json.dumps({'products': [{'id': i, 'name': 'Item %d' % i, 'qty': i * 3} for i in range(50)], 'sales': [{'receipt': '000%d' % i} for i in range(20)]})
old.execute("INSERT INTO pos_state VALUES(1,?,7,'2026-12-08 10:00:00')", (state,))
def dump(c, t): return c.execute('SELECT * FROM %s ORDER BY 1' % t).fetchall()
before = {t: dump(old, t) for t in ('pos_state', 'sync_outbox', 'schema_migrations')}
backup = legacy + '.before-ledger.bak'
old.execute("VACUUM INTO '%s'" % backup)
migrate(old); migrate(old)
after = {t: dump(old, t) for t in ('pos_state', 'sync_outbox', 'schema_migrations')}
check('existing tables and rows are identical after migrating an existing database', before == after)
check('migrating twice is harmless', old.execute('SELECT count(*) FROM ledger_schema').fetchone()[0] == 1)
check('the pre-migration copy opens and holds the original state', sqlite3.connect(backup).execute('SELECT state_json FROM pos_state').fetchone()[0] == state)
check('the pre-migration copy has no ledger tables', sqlite3.connect(backup).execute("SELECT count(*) FROM sqlite_master WHERE name='payment_attempts'").fetchone()[0] == 0)

print('Payment attempts')
db, path = fresh()
r = run(db, 'pay_create', attempt(1))
check('a new attempt is created as initiating', r['changed'] == 1 and r['row']['status'] == 'initiating', r)
check('the amount and phone are kept', r['row']['data']['amount'] == 500 and r['row']['data']['phone'] == '254700000001')
r2 = run(db, 'pay_create', attempt(99, idem='idem-1'))
check('the same idempotency key returns the first attempt and creates nothing', r2['changed'] == 0 and r2['row']['id'] == 'pa1', r2)
check('only one attempt exists', db.execute('SELECT count(*) FROM payment_attempts').fetchone()[0] == 1)
check('only one creation event was logged', db.execute('SELECT count(*) FROM payment_events').fetchone()[0] == 1)

u = run(db, 'pay_update', {'id': 'pa1', 'from': ['initiating'], 'to': 'prompt_sent', 'checkout_id': 'ws_CO_1', 'patch': {'merchantRequestId': 'MR-1'}, 'event': {'name': 'prompt_sent', 'detail': {'checkoutId': 'ws_CO_1'}}})
check('initiating moves to prompt_sent and stores the CheckoutRequestID', u['changed'] == 1 and u['row']['status'] == 'prompt_sent' and u['row']['checkout_id'] == 'ws_CO_1', u)
check('the update keeps the earlier data and adds the new', u['row']['data']['amount'] == 500 and u['row']['data']['merchantRequestId'] == 'MR-1')
u2 = run(db, 'pay_update', {'id': 'pa1', 'from': ['initiating'], 'to': 'failed', 'patch': {}})
check('a stale update from the wrong state changes nothing', u2['changed'] == 0 and u2['row']['status'] == 'prompt_sent', u2)
check('and writes no event', db.execute("SELECT count(*) FROM payment_events WHERE name='failed'").fetchone()[0] == 0)

run(db, 'pay_update', {'id': 'pa1', 'from': ['prompt_sent'], 'to': 'confirmed', 'patch': {'mpesaReceipt': 'QWE123'}})
late = run(db, 'pay_update', {'id': 'pa1', 'from': ['prompt_sent', 'initiating'], 'to': 'failed', 'patch': {}})
check('a late "failed" cannot overwrite a confirmed payment', late['changed'] == 0 and late['row']['status'] == 'confirmed', late)
run(db, 'pay_update', {'id': 'pa1', 'from': ['confirmed'], 'to': 'matched', 'patch': {'saleId': 's1'}})
err = raises(lambda: db.execute("UPDATE payment_attempts SET status='failed' WHERE id='pa1'"))
check('a matched payment is final, even against direct SQL', err and 'cannot change state' in err, err)
err = raises(lambda: db.execute("UPDATE payment_attempts SET data=json_set(data,'$.amount',1) WHERE id='pa1'"))
check('the amount of a payment cannot be edited', err and 'cannot change' in err, err)
err = raises(lambda: db.execute("DELETE FROM payment_attempts WHERE id='pa1'"))
check('a payment record cannot be deleted', err and 'cannot be deleted' in err, err)

run(db, 'pay_create', attempt(2))
err = raises(lambda: run(db, 'pay_update', {'id': 'pa2', 'from': ['initiating'], 'to': 'prompt_sent', 'checkout_id': 'ws_CO_1', 'patch': {}}))
check('two attempts cannot share a CheckoutRequestID', err and 'UNIQUE' in err, err)
check('and the failed step left that attempt untouched', run(db, 'pay_get', {'id': 'pa2'})['row']['status'] == 'initiating')
check('lookup by CheckoutRequestID works', run(db, 'pay_get', {'checkout_id': 'ws_CO_1'})['row']['id'] == 'pa1')
check('lookup by idempotency key works', run(db, 'pay_get', {'idem': 'idem-2'})['row']['id'] == 'pa2')
check('listing by status', [x['id'] for x in run(db, 'pay_list', {'statuses': ['initiating']})['rows']] == ['pa2'])
check('listing by sale', [x['id'] for x in run(db, 'pay_list', {'sale_ref': '000121'})['rows']] == ['pa1'])
ev = run(db, 'pay_events', {'id': 'pa1'})['rows']
check('the audit trail shows every step in order', [e['name'] for e in ev] == ['created', 'prompt_sent', 'confirmed', 'matched'], [e['name'] for e in ev])
err = raises(lambda: db.execute("UPDATE payment_events SET name='x' WHERE seq=1"))
check('the payment log cannot be edited', err and 'only be added to' in err, err)
err = raises(lambda: db.execute('DELETE FROM payment_events'))
check('the payment log cannot be emptied', err and 'only be added to' in err, err)
run(db, 'pay_event', {'id': 'pa2', 'name': 'status_query', 'detail': {'resultCode': '1037'}})
check('a note can be added to the log without changing the state', run(db, 'pay_get', {'id': 'pa2'})['row']['status'] == 'initiating' and run(db, 'pay_events', {'id': 'pa2'})['rows'][-1]['name'] == 'status_query')

print('Callbacks')
a = run(db, 'cb_put', {'checkout_id': 'ws_CO_1', 'body': '{"Body":{}}', 'source': 'relay'})
check('a new callback is stored as first', a['first'] == 1 and a['dup_count'] == 0, a)
b = run(db, 'cb_put', {'checkout_id': 'ws_CO_1', 'body': '{"Body":{}}', 'source': 'relay'})
check('a repeated callback is counted and not stored twice', b['first'] == 0 and b['dup_count'] == 1 and b['id'] == a['id'], b)
c = run(db, 'cb_put', {'checkout_id': 'ws_CO_1', 'body': '{"Body":{"x":1}}', 'source': 'relay'})
check('a different body for the same prompt is kept separately', c['id'] != a['id'])
check('both are waiting to be handled', len(run(db, 'cb_pending', {})['rows']) == 2)
run(db, 'cb_handled', {'id': a['id']})
check('handled callbacks leave the waiting list', [x['id'] for x in run(db, 'cb_pending', {})['rows']] == [c['id']])

print('KRA invoices')
d1 = run(db, 'fiscal_create', invoice('000101'))
check('the first invoice gets number 1 and starts as awaiting', d1['changed'] == 1 and d1['row']['invc_no'] == 1 and d1['row']['status'] == 'awaiting', d1)
d2 = run(db, 'fiscal_create', invoice('000102'))
check('the next gets number 2', d2['row']['invc_no'] == 2)
again = run(db, 'fiscal_create', invoice('000101', id='fd-other'))
check('creating the same sale again returns the original and uses no number', again['changed'] == 0 and again['row']['id'] == 'fd-000101' and again['row']['invc_no'] == 1, again)
d3 = run(db, 'fiscal_create', invoice('000103'))
check('the number after a repeat is still 3 (none was skipped or wasted)', d3['row']['invc_no'] == 3, d3)
other = run(db, 'fiscal_create', invoice('000101', id='fd-prod', env='production'))
check('another environment counts separately', other['row']['invc_no'] == 1)
cn = run(db, 'fiscal_create', invoice('000101-R1', 'credit_note'))
check('a credit note takes the next number in the same sequence', cn['row']['invc_no'] == 4 and cn['row']['doc_type'] == 'credit_note', cn)
st = run(db, 'fiscal_create', invoice('000200', id='fd-start', bhf='01', start=500))
check('a configured starting number is used for a new branch', st['row']['invc_no'] == 500)
err = raises(lambda: run(db, 'fiscal_create', invoice('000300', id='fd-000101')))
check('a clashing id fails', err is not None, err)
check('and rolls everything back, so the counter did not move', run(db, 'fiscal_create', invoice('000301'))['row']['invc_no'] == 5)
err = raises(lambda: db.execute("INSERT INTO fiscal_docs(id,local_ref,doc_type,env,bhf,invc_no,status,created_at,updated_at,data) VALUES('z','zz','sale','sandbox','00',2,'awaiting','t','t','{}')"))
check('an invoice number cannot be used twice', err and 'UNIQUE' in err, err)

print('KRA invoice states')
f = run(db, 'fiscal_update', {'id': 'fd-000101', 'from': ['awaiting'], 'to': 'submitted', 'patch': {'attempts': 1}})
check('awaiting moves to submitted', f['changed'] == 1 and f['row']['status'] == 'submitted')
f2 = run(db, 'fiscal_update', {'id': 'fd-000101', 'from': ['awaiting'], 'to': 'submitted', 'patch': {'attempts': 2}})
check('a second sender cannot take the same invoice', f2['changed'] == 0 and f2['row']['data']['attempts'] == 1, f2)
f3 = run(db, 'fiscal_update', {'id': 'fd-000101', 'from': ['submitted'], 'to': 'accepted', 'patch': {'response': {'resultCd': '000', 'rcptSign': 'ABCD1234EFGH5678', 'curRcptNo': 7}}})
check('KRA acceptance is stored with the whole answer', f3['row']['status'] == 'accepted' and f3['row']['data']['response']['rcptSign'] == 'ABCD1234EFGH5678', f3)
check('the frozen request survived the updates unchanged', f3['row']['data']['request'] == invoice('x')['data']['request'])
late = run(db, 'fiscal_update', {'id': 'fd-000101', 'from': ['submitted', 'awaiting', 'unknown'], 'to': 'rejected', 'patch': {}})
check('a late timeout cannot undo an accepted invoice', late['changed'] == 0 and late['row']['status'] == 'accepted', late)
err = raises(lambda: db.execute("UPDATE fiscal_docs SET status='rejected' WHERE id='fd-000101'"))
check('an accepted invoice is final, even against direct SQL', err and 'cannot change state' in err, err)
err = raises(lambda: run(db, 'fiscal_update', {'id': 'fd-000102', 'from': ['awaiting'], 'to': 'submitted', 'patch': {'request': {'totAmt': 1}}}))
check('the invoice request cannot be rewritten', err and 'frozen' in err, err)
check('and that failed step changed nothing and logged nothing', run(db, 'fiscal_get', {'id': 'fd-000102'})['row']['status'] == 'awaiting' and [e['name'] for e in run(db, 'fiscal_events', {'id': 'fd-000102'})['rows']] == ['created'])
err = raises(lambda: db.execute("UPDATE fiscal_docs SET invc_no=99 WHERE id='fd-000102'"))
check('an invoice number cannot be changed', err and 'cannot change' in err, err)
err = raises(lambda: db.execute("DELETE FROM fiscal_docs WHERE id='fd-000101'"))
check('an invoice record cannot be deleted', err and 'cannot be deleted' in err, err)
err = raises(lambda: db.execute("UPDATE kra_counters SET next=1"))
check('the invoice counter cannot go backwards', err and 'only move forward' in err, err)
err = raises(lambda: db.execute("DELETE FROM kra_counters"))
check('the invoice counter cannot be deleted', err and 'cannot be deleted' in err, err)
err = raises(lambda: db.execute("DELETE FROM fiscal_events"))
check('the KRA log cannot be emptied', err and 'only be added to' in err, err)
run(db, 'fiscal_update', {'id': 'fd-000102', 'from': ['awaiting'], 'to': 'submitted', 'patch': {}})
run(db, 'fiscal_update', {'id': 'fd-000102', 'from': ['submitted'], 'to': 'unknown', 'patch': {'note': 'timeout'}})
run(db, 'fiscal_update', {'id': 'fd-000103', 'from': ['awaiting'], 'to': 'rejected', 'patch': {'response': {'resultCd': '910'}}})
counts = run(db, 'fiscal_counts', {'env': 'sandbox'})['counts']
check('counts by state for the Owner', counts.get('accepted') == 1 and counts.get('unknown') == 1 and counts.get('rejected') == 1 and counts.get('awaiting') == 3, counts)
check('listing unresolved invoices', sorted(x['local_ref'] for x in run(db, 'fiscal_list', {'statuses': ['unknown', 'rejected'], 'env': 'sandbox'})['rows']) == ['000102', '000103'])
check('listing by type', [x['local_ref'] for x in run(db, 'fiscal_list', {'doc_type': 'credit_note'})['rows']] == ['000101-R1'])
check('listing by date range', len(run(db, 'fiscal_list', {'from': '2000-01-01', 'to': '2999-01-01'})['rows']) >= 6 and run(db, 'fiscal_list', {'from': '2999-01-01'})['rows'] == [])
fam = lambda base, t='sale', env='sandbox': [x['local_ref'] for x in run(db, 'fiscal_family', {'base': base, 'doc_type': t, 'env': env})['rows']]
run(db, 'fiscal_create', invoice('000555'))
run(db, 'fiscal_create', invoice('000555~2'))
run(db, 'fiscal_create', invoice('0005550'))
run(db, 'fiscal_create', invoice('000555-CN~1', 'credit_note'))
check('all attempts for one receipt are found, and no look-alike receipt', fam('000555') == ['000555', '000555~2'])
check('credit note attempts are kept apart from sale attempts', fam('000555-CN', 'credit_note') == ['000555-CN~1'] and fam('000555-CN') == [])
check('and an environment is kept apart from another', fam('000555', 'sale', 'production') == [])
check('a % in the reference is not a wildcard', fam('0005%') == [])
check('looking up by the local receipt reference', run(db, 'fiscal_get', {'local_ref': '000101', 'env': 'sandbox'})['row']['id'] == 'fd-000101')
check('the full audit trail of an accepted invoice', [e['name'] for e in run(db, 'fiscal_events', {'id': 'fd-000101'})['rows']] == ['created', 'submitted', 'accepted'])

print('Settings store')
run(db, 'kv_set', {'key': 'item:p1', 'value': {'itemCd': 'KE2NTBA0000012', 'taxTyCd': 'D'}})
run(db, 'kv_set', {'key': 'item:p2', 'value': {'itemCd': 'KE2NTBA0000013'}})
run(db, 'kv_set', {'key': 'sync:codes', 'value': {'lastReqDt': '20261208000000'}})
run(db, 'kv_set', {'key': 'item:p1', 'value': {'itemCd': 'KE2NTBA0000012', 'taxTyCd': 'B'}})
check('a stored value is read back as it was saved', run(db, 'kv_get', {'key': 'item:p1'})['value'] == {'itemCd': 'KE2NTBA0000012', 'taxTyCd': 'B'})
check('a missing value is null', run(db, 'kv_get', {'key': 'nope'})['value'] is None)
check('listing by prefix', [x['key'] for x in run(db, 'kv_list', {'prefix': 'item:'})['rows']] == ['item:p1', 'item:p2'])

print('Restart')
db.close()
db2 = sqlite3.connect(path, isolation_level=None); migrate(db2)
check('everything is still there after the app is closed and opened again', run(db2, 'fiscal_get', {'id': 'fd-000101'})['row']['status'] == 'accepted' and run(db2, 'pay_get', {'id': 'pa1'})['row']['status'] == 'matched')
check('the invoice counter carries on after the restart', run(db2, 'fiscal_create', invoice('000400'))['row']['invc_no'] == 10)

print('\n%d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
