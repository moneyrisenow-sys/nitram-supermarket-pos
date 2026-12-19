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


print('Recovery backup: export in pages, merge-only import')
PAGES = [('docs', 'rec_export_docs', 'id'), ('fevents', 'rec_export_fevents', 'seq'), ('pay', 'rec_export_pay', 'id'),
         ('pevents', 'rec_export_pevents', 'seq'), ('cb', 'rec_export_cb', 'id'), ('kv', 'rec_export_kv', 'key')]
def export_all(c, limit=2):
    out = {}
    for name, op, key in PAGES:
        rows, after = [], None
        while True:
            args = {'limit': limit}
            if after is not None: args['after'] = after
            page = run(c, op, args)['rows']
            rows += page
            if len(page) < limit: break
            last = page[-1]
            after = last[key] if key in last else last['id']
        out[name] = rows
    out['counters'] = run(c, 'rec_export_counters', {})['rows']
    return out
IMPORTS = [('docs', 'rec_import_docs'), ('fevents', 'rec_import_fevents'), ('pay', 'rec_import_pay'), ('pevents', 'rec_import_pevents'),
           ('cb', 'rec_import_cb'), ('kv', 'rec_import_kv'), ('counters', 'rec_import_counters')]
def import_all(c, dump, size=2):
    res = {'conflicts': [], 'skipped': []}
    for name, op in IMPORTS:
        rows = dump[name]
        for i in range(0, max(1, len(rows)), size):
            r = run(c, op, {'rows': rows[i:i + size]})
            res['conflicts'] += r.get('conflicts', []); res['skipped'] += r.get('skipped', [])
    run(c, 'rec_import_finish', {})
    return res
def snapshot(c):
    return {t: c.execute('SELECT * FROM %s ORDER BY 1,2' % t).fetchall() for t in ('fiscal_docs', 'payment_attempts', 'kra_counters', 'kra_kv')} | \
           {'fev': [x[1:] for x in c.execute('SELECT * FROM fiscal_events ORDER BY seq').fetchall()],
            'pev': [x[1:] for x in c.execute('SELECT * FROM payment_events ORDER BY seq').fetchall()],
            'cb': [x[1:] for x in c.execute('SELECT * FROM callback_inbox ORDER BY id').fetchall()]}

a, _ = fresh()
for i in (1, 2, 3):
    run(a, 'pay_create', attempt(i))
run(a, 'pay_update', {'id': 'pa1', 'from': ['initiating'], 'to': 'matched', 'checkout_id': 'ws_CO_1', 'patch': {'receipt': 'NLJ7RT61SV'}, 'event': {'name': 'matched', 'detail': {'sale': '000121'}}})
run(a, 'pay_update', {'id': 'pa2', 'from': ['initiating'], 'to': 'awaiting_confirmation', 'checkout_id': 'ws_CO_2', 'patch': {}})
run(a, 'cb_put', {'checkout_id': 'ws_CO_1', 'body': '{"ResultCode":0}'}); run(a, 'cb_put', {'checkout_id': 'ws_CO_1', 'body': '{"ResultCode":0}'})
run(a, 'cb_put', {'checkout_id': 'ws_CO_2', 'body': '{"ResultCode":1032}'}); run(a, 'cb_handled', {'id': 2})
for ref in ('000201', '000202', '000203', '000204'):
    run(a, 'fiscal_create', invoice(ref))
run(a, 'fiscal_update', {'id': 'fd-000201', 'from': ['awaiting'], 'to': 'submitted', 'patch': {}})
run(a, 'fiscal_update', {'id': 'fd-000201', 'from': ['submitted'], 'to': 'accepted', 'patch': {'response': {'rcptSign': 'SIGN000000000001', 'curRcptNo': 1}}, 'event': {'name': 'accepted', 'detail': {'receipt': 1}}})
run(a, 'fiscal_update', {'id': 'fd-000202', 'from': ['awaiting'], 'to': 'submitted', 'patch': {}})
run(a, 'fiscal_update', {'id': 'fd-000202', 'from': ['submitted'], 'to': 'unknown', 'patch': {'note': 'timeout'}})
run(a, 'fiscal_update', {'id': 'fd-000203', 'from': ['awaiting'], 'to': 'rejected', 'patch': {'rejection': {'code': '910'}}})
run(a, 'fiscal_create', invoice('000201-CN~1', 'credit_note', data={'request': {'orgInvcNo': 1, 'totAmt': 120.5}}))
run(a, 'kv_set', {'key': 'item:p1', 'value': {'cd': 'KE2NTU0000001', 'seq': 1}})
run(a, 'kv_set', {'key': 'item:p2', 'value': {'cd': 'KE2NTU0000002', 'seq': 2}})
run(a, 'kv_set', {'key': 'sync:codes', 'value': {'lastReqDt': '20261210080000'}})
dump = export_all(a)
check('the export covers every table, in small pages', len(dump['docs']) == 5 and len(dump['pay']) == 3 and len(dump['kv']) == 3 and len(dump['cb']) == 2 and len(dump['fevents']) >= 8 and len(dump['pevents']) >= 3, {k: len(v) for k, v in dump.items()})
check('and it carries the invoice counter', dump['counters'] == [{'env': 'sandbox', 'bhf': '00', 'next': 6}], dump['counters'])
whole = export_all(a, limit=1000)
check('a different page size gives the same export', json.dumps(whole, sort_keys=True) == json.dumps(dump, sort_keys=True))

b, _ = fresh()
res = import_all(b, dump)
check('on a new computer the import brings back everything, exactly', snapshot(b) == snapshot(a))
check('with nothing handed back', res['conflicts'] == [] and res['skipped'] == [], res)
check('the next invoice number carries on, no number is used twice', run(b, 'fiscal_create', invoice('000300'))['row']['invc_no'] == 6)
b2, _ = fresh(); import_all(b2, dump)
before = snapshot(b2); import_all(b2, dump)
check('importing the same file twice changes nothing', snapshot(b2) == before)
check('an accepted invoice came back with its signature and its history', run(b2, 'fiscal_get', {'id': 'fd-000201'})['row']['data']['response']['rcptSign'] == 'SIGN000000000001' and [e['name'] for e in run(b2, 'fiscal_events', {'id': 'fd-000201'})['rows']] == ['created', 'submitted', 'accepted'])

print('Recovery backup: it can never roll anything back')
c, _ = fresh()
import_all(c, dump)
run(c, 'fiscal_update', {'id': 'fd-000202', 'from': ['unknown'], 'to': 'accepted', 'patch': {'response': {'rcptSign': 'SIGN000000000002', 'curRcptNo': 2}}, 'event': {'name': 'accepted'}})
for ref in ('000205', '000206', '000207'): run(c, 'fiscal_create', invoice(ref))
run(c, 'pay_update', {'id': 'pa2', 'from': ['awaiting_confirmation'], 'to': 'matched', 'patch': {'receipt': 'QWE123'}, 'event': {'name': 'matched'}})
newer = snapshot(c)
import_all(c, dump)
after = snapshot(c)
check('an older file does not lower the invoice counter', after['kra_counters'] == newer['kra_counters'] and after['kra_counters'][0][2] == 9, after['kra_counters'])
check('an older file does not turn an accepted invoice back into "unknown"', run(c, 'fiscal_get', {'id': 'fd-000202'})['row']['status'] == 'accepted')
check('an older file does not turn a matched payment back', run(c, 'pay_get', {'id': 'pa2'})['row']['status'] == 'matched')
check('nothing that was here is gone or changed', all(x in after['fiscal_docs'] for x in newer['fiscal_docs']) and all(x in after['payment_attempts'] for x in newer['payment_attempts']) and len(after['fev']) >= len(newer['fev']) and after['fev'][:len(newer['fev'])] == newer['fev'])
# the age rule: a copy in the file that is older than the local one never replaces it (these states are not locked by the database, so only the rule protects them)
c2, _ = fresh()
import_all(c2, dump)
run(c2, 'pay_update', {'id': 'pa3', 'from': ['initiating'], 'to': 'failed', 'patch': {'why': 'cancelled at the till'}, 'event': {'name': 'failed'}})
run(c2, 'fiscal_update', {'id': 'fd-000204', 'from': ['awaiting'], 'to': 'submitted', 'patch': {}})
run(c2, 'fiscal_update', {'id': 'fd-000204', 'from': ['submitted'], 'to': 'unknown', 'patch': {'note': 'no answer'}})
import_all(c2, dump)
check('an older copy of a payment does not undo what happened later here', run(c2, 'pay_get', {'id': 'pa3'})['row']['status'] == 'failed')
check('an older copy of an invoice does not undo what happened later here', run(c2, 'fiscal_get', {'id': 'fd-000204'})['row']['status'] == 'unknown')
check('importing the old file again does not add duplicate history', len(after['fev']) == len(newer['fev']) and len(after['pev']) == len(newer['pev']))

d, _ = fresh()
import_all(d, dump)
run(a, 'fiscal_update', {'id': 'fd-000202', 'from': ['unknown'], 'to': 'accepted', 'patch': {'response': {'rcptSign': 'SIGN000000000002', 'curRcptNo': 2}}, 'event': {'name': 'accepted'}})
run(a, 'fiscal_create', invoice('000208'))
dump2 = export_all(a)
import_all(d, dump2)
check('a newer file moves an older record forward', run(d, 'fiscal_get', {'id': 'fd-000202'})['row']['status'] == 'accepted' and run(d, 'fiscal_get', {'id': 'fd-000202'})['row']['data']['response']['curRcptNo'] == 2)
check('and brings the new invoice and the counter with it', run(d, 'fiscal_get', {'local_ref': '000208', 'env': 'sandbox'})['row']['invc_no'] == 6 and snapshot(d)['kra_counters'][0][2] == 7)

e, _ = fresh()
import_all(e, dump)
forged = json.loads(json.dumps(dump['docs']))
forged[0]['status'] = 'rejected'; forged[0]['updated_at'] = '2999-01-01T00:00:00.000Z'
run(e, 'rec_import_docs', {'rows': forged})
check('a file can never replace an accepted invoice', run(e, 'fiscal_get', {'id': forged[0]['id']})['row']['status'] == 'accepted')
changed = json.loads(json.dumps(dump['docs']))
for r in changed:
    if r['id'] == 'fd-000202': r['data']['request']['totAmt'] = 1; r['updated_at'] = '2999-01-01T00:00:00.000Z'; r['status'] = 'attention'
err = raises(lambda: run(e, 'rec_import_docs', {'rows': changed}))
check('a file whose invoice request differs from the one stored is refused, and nothing of that piece is kept', err and 'frozen' in err and run(e, 'fiscal_get', {'id': 'fd-000202'})['row']['data']['request']['totAmt'] == 120.5, err)

print('Recovery backup: conflicts are handed back, never overwritten')
f, _ = fresh()
run(f, 'fiscal_create', invoice('000999', id='fd-other'))        # a different invoice that took invoice number 1 here
res = import_all(f, dump)
mine = run(f, 'fiscal_get', {'id': 'fd-other'})['row']
check('an invoice number used by two different records: the local one stays', mine['invc_no'] == 1 and mine['local_ref'] == '000999')
check('and the file\'s record is handed back for the Owner, with its full content', any(x['id'] == 'fd-000201' and x['data']['response']['rcptSign'] == 'SIGN000000000001' for x in res['conflicts']), [x['id'] for x in res['conflicts']])
check('the counter is above every invoice number that exists', snapshot(f)['kra_counters'][0][2] >= 2 + len([r for r in dump['docs'] if r['id'] != 'fd-000201']) - 1)
g, _ = fresh()
run(g, 'kv_set', {'key': 'item:z', 'value': {'cd': 'KE2NTU0000001', 'seq': 1}})
res = import_all(g, dump)
check('an item code already given to another product is not given twice', [x['key'] for x in res['skipped']] == ['item:p1'] and run(g, 'kv_get', {'key': 'item:p1'})['value'] is None and run(g, 'kv_get', {'key': 'item:p2'})['value']['cd'] == 'KE2NTU0000002', res['skipped'])
run(g, 'kv_set', {'key': 'recovery:last', 'value': {'at': 'x'}})
tampered = {'rows': [{'key': 'recovery:last', 'value': {'at': 'FILE'}, 'updated_at': '2999-01-01T00:00:00.000Z'}]}
run(g, 'rec_import_kv', tampered)
check('settings that belong to this computer are not taken from a file', run(g, 'kv_get', {'key': 'recovery:last'})['value'] == {'at': 'x'})

print('Recovery backup: the invoice counter')
h, _ = fresh()
run(h, 'fiscal_create', invoice('000700'))
check('the Owner can raise the next invoice number', run(h, 'kra_counter_raise', {'env': 'sandbox', 'bhf': '00', 'to': 500})['next'] == 500)
check('but never lower it', run(h, 'kra_counter_raise', {'env': 'sandbox', 'bhf': '00', 'to': 20})['next'] == 500)
check('and not by a typing mistake of more than a million', run(h, 'kra_counter_raise', {'env': 'sandbox', 'bhf': '00', 'to': 99999999})['next'] == 500)
check('the next invoice then uses the raised number', run(h, 'fiscal_create', invoice('000701'))['row']['invc_no'] == 500)
check('the summary says what is held', run(h, 'rec_summary', {})['docs'] == 2 and run(h, 'rec_summary', {})['counters'] == [{'env': 'sandbox', 'bhf': '00', 'next': 501}])

print('\n%d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
