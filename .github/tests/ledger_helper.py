"""A small stand-in for the desktop app's ledger, used by the browser behaviour tests.

LABEL: SIMULATED. It runs the real SQLite engine on the real ledger.sql with the same rules as
ledger_runner.rs (one transaction per operation, ?1 bound only when the statement uses it), so the
browser tests exercise the real database rules. There is no Safaricom and no KRA here.

    python3 -I ledger_helper.py path/to/database.sqlite3
Reads one JSON line {"op": "...", "args": "<json text>"} per request and answers one JSON line,
{"ok": "<json text>"} or {"error": "message"}.
"""
import json, os, sqlite3, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SQL = open(os.path.join(HERE, '..', 'patches', 'foundation', 'ledger.sql'), encoding='utf-8').read()
NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

def sections():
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

def run(db, op, text):
    if op not in SEC or op == 'schema': raise ValueError('Unknown ledger operation.')
    stmts = [s.replace('{NOW}', NOW) for s in statements(op)]
    db.execute('BEGIN IMMEDIATE')
    try:
        bind = lambda s: (text,) if '?1' in s else ()
        for s in stmts[:-1]: db.execute(s, bind(s))
        out = db.execute(stmts[-1], bind(stmts[-1])).fetchone()[0]
        db.execute('COMMIT')
        return out
    except Exception:
        db.execute('ROLLBACK')
        raise

def main():
    db = sqlite3.connect(sys.argv[1], isolation_level=None)
    db.executescript('\n'.join(SEC['schema']))
    db.execute("INSERT OR IGNORE INTO ledger_schema(version,applied_at) VALUES(1,%s)" % NOW)
    for line in sys.stdin:
        line = line.strip()
        if not line: continue
        try:
            req = json.loads(line)
            reply = {'ok': run(db, req['op'], req['args'])}
        except Exception as e:
            reply = {'error': str(e)}
        sys.stdout.write(json.dumps(reply) + '\n'); sys.stdout.flush()

if __name__ == '__main__':
    main()
