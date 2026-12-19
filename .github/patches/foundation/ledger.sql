-- NITRAM payment and fiscal ledger.
--
-- These tables are NEW. They sit beside pos_state in the same SQLite file and never change it.
-- They are kept out of backups and restores on purpose: restoring an old backup must not roll
-- back payments or let a KRA invoice number be used twice.
--
-- The app runs this file through a tiny runner (ledger_runner.rs). The tests run the very same
-- file through the same rules (.github/tests/ledger.sql.test.py).
--   "-- schema"      one block of statements, run when the app starts.
--   "-- op: name"    one operation. Statements are separated by a line holding only ";;".
--                    The last statement is a SELECT returning one text value (JSON). The whole
--                    operation is one transaction. ?1 is the JSON text sent by the web part.
--   {NOW}            is replaced by the current UTC time.
--
-- schema
CREATE TABLE IF NOT EXISTS ledger_schema(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS payment_attempts(
 id TEXT PRIMARY KEY,
 idem TEXT NOT NULL UNIQUE,
 sale_ref TEXT NOT NULL,
 checkout_id TEXT UNIQUE,
 status TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 data TEXT NOT NULL CHECK(json_valid(data))
);
CREATE INDEX IF NOT EXISTS payment_attempts_status ON payment_attempts(status);
CREATE INDEX IF NOT EXISTS payment_attempts_sale ON payment_attempts(sale_ref);
CREATE TABLE IF NOT EXISTS payment_events(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 attempt_id TEXT NOT NULL,
 at TEXT NOT NULL,
 name TEXT NOT NULL,
 detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail))
);
CREATE INDEX IF NOT EXISTS payment_events_attempt ON payment_events(attempt_id);
CREATE TABLE IF NOT EXISTS callback_inbox(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 checkout_id TEXT NOT NULL,
 body TEXT NOT NULL,
 source TEXT NOT NULL,
 received_at TEXT NOT NULL,
 dup_count INTEGER NOT NULL DEFAULT 0,
 handled_at TEXT,
 UNIQUE(checkout_id,body)
);

CREATE TABLE IF NOT EXISTS kra_counters(
 env TEXT NOT NULL,
 bhf TEXT NOT NULL,
 next INTEGER NOT NULL CHECK(next>=1),
 PRIMARY KEY(env,bhf)
);
CREATE TABLE IF NOT EXISTS fiscal_docs(
 id TEXT PRIMARY KEY,
 local_ref TEXT NOT NULL,
 doc_type TEXT NOT NULL CHECK(doc_type IN ('sale','credit_note')),
 env TEXT NOT NULL,
 bhf TEXT NOT NULL,
 invc_no INTEGER NOT NULL,
 status TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 data TEXT NOT NULL CHECK(json_valid(data)),
 UNIQUE(local_ref,doc_type,env),
 UNIQUE(env,bhf,invc_no)
);
CREATE INDEX IF NOT EXISTS fiscal_docs_status ON fiscal_docs(status);
CREATE TABLE IF NOT EXISTS fiscal_events(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 doc_id TEXT NOT NULL,
 at TEXT NOT NULL,
 name TEXT NOT NULL,
 detail TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail))
);
CREATE INDEX IF NOT EXISTS fiscal_events_doc ON fiscal_events(doc_id);
CREATE TABLE IF NOT EXISTS kra_kv(
 key TEXT PRIMARY KEY,
 value TEXT NOT NULL CHECK(json_valid(value)),
 updated_at TEXT NOT NULL
);

CREATE VIEW IF NOT EXISTS payment_attempts_json AS
 SELECT id,idem,sale_ref,checkout_id,status,created_at,
  json_object('id',id,'idem',idem,'sale_ref',sale_ref,'checkout_id',checkout_id,'status',status,'created_at',created_at,'updated_at',updated_at,'data',json(data)) AS j
 FROM payment_attempts;
CREATE VIEW IF NOT EXISTS fiscal_docs_json AS
 SELECT id,local_ref,doc_type,env,bhf,invc_no,status,created_at,
  json_object('id',id,'local_ref',local_ref,'doc_type',doc_type,'env',env,'bhf',bhf,'invc_no',invc_no,'status',status,'created_at',created_at,'updated_at',updated_at,'data',json(data)) AS j
 FROM fiscal_docs;

-- Nothing here is ever deleted, and the log tables can only be added to.
CREATE TRIGGER IF NOT EXISTS payment_events_no_update BEFORE UPDATE ON payment_events BEGIN SELECT RAISE(ABORT,'the payment log can only be added to'); END;
CREATE TRIGGER IF NOT EXISTS payment_events_no_delete BEFORE DELETE ON payment_events BEGIN SELECT RAISE(ABORT,'the payment log can only be added to'); END;
CREATE TRIGGER IF NOT EXISTS fiscal_events_no_update BEFORE UPDATE ON fiscal_events BEGIN SELECT RAISE(ABORT,'the KRA log can only be added to'); END;
CREATE TRIGGER IF NOT EXISTS fiscal_events_no_delete BEFORE DELETE ON fiscal_events BEGIN SELECT RAISE(ABORT,'the KRA log can only be added to'); END;
CREATE TRIGGER IF NOT EXISTS payment_attempts_no_delete BEFORE DELETE ON payment_attempts BEGIN SELECT RAISE(ABORT,'payment records cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS fiscal_docs_no_delete BEFORE DELETE ON fiscal_docs BEGIN SELECT RAISE(ABORT,'KRA invoice records cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS kra_counters_no_delete BEFORE DELETE ON kra_counters BEGIN SELECT RAISE(ABORT,'invoice counters cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS kra_counters_forward_only BEFORE UPDATE ON kra_counters WHEN NEW.next<OLD.next BEGIN SELECT RAISE(ABORT,'invoice numbers only move forward'); END;
-- A payment that is matched to a sale, or settled by the Owner, is final.
CREATE TRIGGER IF NOT EXISTS payment_attempts_final BEFORE UPDATE ON payment_attempts WHEN OLD.status IN ('matched','settled') AND NEW.status<>OLD.status BEGIN SELECT RAISE(ABORT,'a matched or settled payment cannot change state'); END;
CREATE TRIGGER IF NOT EXISTS payment_attempts_keep_identity BEFORE UPDATE ON payment_attempts WHEN OLD.sale_ref<>NEW.sale_ref OR OLD.idem<>NEW.idem OR (OLD.checkout_id IS NOT NULL AND NEW.checkout_id IS NOT OLD.checkout_id) OR json_extract(OLD.data,'$.amount') IS NOT json_extract(NEW.data,'$.amount') BEGIN SELECT RAISE(ABORT,'the sale, key, amount and CheckoutRequestID of a payment cannot change'); END;
-- A KRA-accepted invoice is final. Its numbers and the request that was sent never change.
CREATE TRIGGER IF NOT EXISTS fiscal_docs_accepted_final BEFORE UPDATE ON fiscal_docs WHEN OLD.status='accepted' AND NEW.status<>'accepted' BEGIN SELECT RAISE(ABORT,'an accepted invoice cannot change state'); END;
CREATE TRIGGER IF NOT EXISTS fiscal_docs_keep_identity BEFORE UPDATE ON fiscal_docs WHEN OLD.local_ref<>NEW.local_ref OR OLD.doc_type<>NEW.doc_type OR OLD.env<>NEW.env OR OLD.bhf<>NEW.bhf OR OLD.invc_no<>NEW.invc_no BEGIN SELECT RAISE(ABORT,'the numbers of a KRA invoice record cannot change'); END;
CREATE TRIGGER IF NOT EXISTS fiscal_docs_frozen_request BEFORE UPDATE ON fiscal_docs WHEN json_extract(OLD.data,'$.request') IS NOT json_extract(NEW.data,'$.request') BEGIN SELECT RAISE(ABORT,'the invoice request is frozen once it is saved'); END;

-- op: pay_create
INSERT INTO payment_attempts(id,idem,sale_ref,status,created_at,updated_at,data)
 VALUES(json_extract(?1,'$.id'),json_extract(?1,'$.idem'),json_extract(?1,'$.sale_ref'),'initiating',{NOW},{NOW},COALESCE(json_extract(?1,'$.data'),'{}'))
 ON CONFLICT(idem) DO NOTHING
;;
INSERT INTO payment_events(attempt_id,at,name,detail)
 SELECT json_extract(?1,'$.id'),{NOW},'created',COALESCE(json_extract(?1,'$.data'),'{}') WHERE changes()>0
;;
SELECT json_object('changed',changes(),'row',json((SELECT j FROM payment_attempts_json WHERE idem=json_extract(?1,'$.idem'))))

-- op: pay_update
UPDATE payment_attempts SET status=json_extract(?1,'$.to'),
 checkout_id=COALESCE(json_extract(?1,'$.checkout_id'),checkout_id),
 data=json_patch(data,COALESCE(json_extract(?1,'$.patch'),'{}')),
 updated_at={NOW}
 WHERE id=json_extract(?1,'$.id') AND status IN (SELECT value FROM json_each(?1,'$.from'))
;;
INSERT INTO payment_events(attempt_id,at,name,detail)
 SELECT json_extract(?1,'$.id'),{NOW},COALESCE(json_extract(?1,'$.event.name'),json_extract(?1,'$.to')),COALESCE(json_extract(?1,'$.event.detail'),'{}') WHERE changes()>0
;;
SELECT json_object('changed',changes(),'row',json((SELECT j FROM payment_attempts_json WHERE id=json_extract(?1,'$.id'))))

-- op: pay_event
INSERT INTO payment_events(attempt_id,at,name,detail)
 SELECT id,{NOW},json_extract(?1,'$.name'),COALESCE(json_extract(?1,'$.detail'),'{}') FROM payment_attempts WHERE id=json_extract(?1,'$.id')
;;
SELECT json_object('changed',changes())

-- op: pay_get
SELECT json_object('row',json((SELECT j FROM payment_attempts_json WHERE id=json_extract(?1,'$.id') OR checkout_id=json_extract(?1,'$.checkout_id') OR idem=json_extract(?1,'$.idem') LIMIT 1)))

-- op: pay_list
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT j FROM payment_attempts_json p
 WHERE (json_extract(?1,'$.statuses') IS NULL OR p.status IN (SELECT value FROM json_each(?1,'$.statuses')))
 AND (json_extract(?1,'$.sale_ref') IS NULL OR p.sale_ref=json_extract(?1,'$.sale_ref'))
 ORDER BY p.created_at DESC,p.id LIMIT COALESCE(json_extract(?1,'$.limit'),500))),'[]')))

-- op: pay_events
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json_object('seq',seq,'at',at,'name',name,'detail',json(detail))) FROM (
 SELECT * FROM payment_events WHERE attempt_id=json_extract(?1,'$.id') ORDER BY seq)),'[]')))

-- op: cb_put
INSERT INTO callback_inbox(checkout_id,body,source,received_at)
 VALUES(json_extract(?1,'$.checkout_id'),json_extract(?1,'$.body'),COALESCE(json_extract(?1,'$.source'),'relay'),{NOW})
 ON CONFLICT(checkout_id,body) DO UPDATE SET dup_count=dup_count+1
;;
SELECT json_object('id',id,'first',dup_count=0,'dup_count',dup_count) FROM callback_inbox WHERE checkout_id=json_extract(?1,'$.checkout_id') AND body=json_extract(?1,'$.body')

-- op: cb_pending
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json_object('id',id,'checkout_id',checkout_id,'body',body,'received_at',received_at,'dup_count',dup_count)) FROM (
 SELECT * FROM callback_inbox WHERE handled_at IS NULL ORDER BY id LIMIT 200)),'[]')))

-- op: cb_handled
UPDATE callback_inbox SET handled_at=COALESCE(handled_at,{NOW}) WHERE id=json_extract(?1,'$.id')
;;
SELECT json_object('changed',changes())

-- op: fiscal_create
INSERT INTO kra_counters(env,bhf,next) VALUES(json_extract(?1,'$.env'),json_extract(?1,'$.bhf'),COALESCE(json_extract(?1,'$.start'),1))
 ON CONFLICT(env,bhf) DO NOTHING
;;
INSERT INTO fiscal_docs(id,local_ref,doc_type,env,bhf,invc_no,status,created_at,updated_at,data)
 SELECT json_extract(?1,'$.id'),json_extract(?1,'$.local_ref'),json_extract(?1,'$.doc_type'),json_extract(?1,'$.env'),json_extract(?1,'$.bhf'),
  (SELECT next FROM kra_counters WHERE env=json_extract(?1,'$.env') AND bhf=json_extract(?1,'$.bhf')),
  'awaiting',{NOW},{NOW},COALESCE(json_extract(?1,'$.data'),'{}')
 WHERE NOT EXISTS(SELECT 1 FROM fiscal_docs WHERE local_ref=json_extract(?1,'$.local_ref') AND doc_type=json_extract(?1,'$.doc_type') AND env=json_extract(?1,'$.env'))
;;
UPDATE kra_counters SET next=next+1 WHERE env=json_extract(?1,'$.env') AND bhf=json_extract(?1,'$.bhf') AND changes()>0
;;
INSERT INTO fiscal_events(doc_id,at,name,detail)
 SELECT json_extract(?1,'$.id'),{NOW},'created','{}' WHERE changes()>0
;;
SELECT json_object('changed',changes(),'row',json((SELECT j FROM fiscal_docs_json WHERE local_ref=json_extract(?1,'$.local_ref') AND doc_type=json_extract(?1,'$.doc_type') AND env=json_extract(?1,'$.env'))))

-- op: fiscal_update
UPDATE fiscal_docs SET status=json_extract(?1,'$.to'),
 data=json_patch(data,COALESCE(json_extract(?1,'$.patch'),'{}')),
 updated_at={NOW}
 WHERE id=json_extract(?1,'$.id') AND status IN (SELECT value FROM json_each(?1,'$.from'))
;;
INSERT INTO fiscal_events(doc_id,at,name,detail)
 SELECT json_extract(?1,'$.id'),{NOW},COALESCE(json_extract(?1,'$.event.name'),json_extract(?1,'$.to')),COALESCE(json_extract(?1,'$.event.detail'),'{}') WHERE changes()>0
;;
SELECT json_object('changed',changes(),'row',json((SELECT j FROM fiscal_docs_json WHERE id=json_extract(?1,'$.id'))))

-- op: fiscal_event
INSERT INTO fiscal_events(doc_id,at,name,detail)
 SELECT id,{NOW},json_extract(?1,'$.name'),COALESCE(json_extract(?1,'$.detail'),'{}') FROM fiscal_docs WHERE id=json_extract(?1,'$.id')
;;
SELECT json_object('changed',changes())

-- op: fiscal_get
SELECT json_object('row',json((SELECT j FROM fiscal_docs_json WHERE id=json_extract(?1,'$.id') OR (local_ref=json_extract(?1,'$.local_ref') AND doc_type=COALESCE(json_extract(?1,'$.doc_type'),'sale') AND env=COALESCE(json_extract(?1,'$.env'),env)) LIMIT 1)))

-- op: fiscal_list
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT j FROM fiscal_docs_json f
 WHERE (json_extract(?1,'$.statuses') IS NULL OR f.status IN (SELECT value FROM json_each(?1,'$.statuses')))
 AND (json_extract(?1,'$.doc_type') IS NULL OR f.doc_type=json_extract(?1,'$.doc_type'))
 AND (json_extract(?1,'$.env') IS NULL OR f.env=json_extract(?1,'$.env'))
 AND (json_extract(?1,'$.from') IS NULL OR f.created_at>=json_extract(?1,'$.from'))
 AND (json_extract(?1,'$.to') IS NULL OR f.created_at<json_extract(?1,'$.to'))
 ORDER BY f.created_at DESC,f.invc_no DESC LIMIT COALESCE(json_extract(?1,'$.limit'),1000) OFFSET COALESCE(json_extract(?1,'$.offset'),0))),'[]')))

-- op: fiscal_family
-- Every attempt that belongs to one receipt: the base reference itself and base~2, base~3 ...
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT j FROM fiscal_docs_json f
 WHERE f.env=json_extract(?1,'$.env') AND f.doc_type=json_extract(?1,'$.doc_type')
 AND (f.local_ref=json_extract(?1,'$.base') OR substr(f.local_ref,1,length(json_extract(?1,'$.base'))+1)=json_extract(?1,'$.base')||'~')
 ORDER BY f.invc_no)),'[]')))

-- op: fiscal_counts
SELECT json_object('counts',json(COALESCE((SELECT json_group_object(status,n) FROM (
 SELECT status,count(*) AS n FROM fiscal_docs WHERE json_extract(?1,'$.env') IS NULL OR env=json_extract(?1,'$.env') GROUP BY status)),'{}')))

-- op: fiscal_events
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json_object('seq',seq,'at',at,'name',name,'detail',json(detail))) FROM (
 SELECT * FROM fiscal_events WHERE doc_id=json_extract(?1,'$.id') ORDER BY seq)),'[]')))

-- op: kv_set
INSERT INTO kra_kv(key,value,updated_at) VALUES(json_extract(?1,'$.key'),json_extract(?1,'$.value'),{NOW})
 ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
;;
SELECT json_object('changed',changes())

-- op: kv_get
SELECT json_object('value',json((SELECT value FROM kra_kv WHERE key=json_extract(?1,'$.key'))))

-- op: kv_list
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json_object('key',key,'value',json(value))) FROM (
 SELECT * FROM kra_kv WHERE substr(key,1,length(json_extract(?1,'$.prefix')))=json_extract(?1,'$.prefix') ORDER BY key)),'[]')))

-- ---------------------------------------------------------------------------------------------
-- Recovery backup. The Owner can write the whole ledger to an encrypted file and read it back on
-- a new computer. Reading it back is a MERGE: it adds what is missing, moves records forward, and
-- can never delete a record, lower an invoice counter or replace an accepted invoice. Whatever
-- cannot be merged (two different records claiming one invoice number, say) is handed back to the
-- web part, which keeps it for the Owner. Each operation is one transaction and takes at most
-- 200 000 characters, so the web part sends the rows in small pieces.
-- ---------------------------------------------------------------------------------------------

-- op: rec_summary
SELECT json_object(
 'docs',(SELECT count(*) FROM fiscal_docs),
 'accepted',(SELECT count(*) FROM fiscal_docs WHERE status='accepted'),
 'unsettled',(SELECT count(*) FROM fiscal_docs WHERE status IN ('awaiting','submitted','unknown','attention')),
 'fiscal_events',(SELECT count(*) FROM fiscal_events),
 'payments',(SELECT count(*) FROM payment_attempts),
 'payment_events',(SELECT count(*) FROM payment_events),
 'callbacks',(SELECT count(*) FROM callback_inbox),
 'kv',(SELECT count(*) FROM kra_kv),
 'counters',json(COALESCE((SELECT json_group_array(json_object('env',env,'bhf',bhf,'next',next)) FROM kra_counters),'[]')))

-- op: rec_export_docs
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT j FROM fiscal_docs_json WHERE id>COALESCE(json_extract(?1,'$.after'),'') ORDER BY id LIMIT COALESCE(json_extract(?1,'$.limit'),100))),'[]')))

-- op: rec_export_fevents
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT json_object('seq',seq,'doc_id',doc_id,'at',at,'name',name,'detail',json(detail)) AS j FROM fiscal_events WHERE seq>COALESCE(json_extract(?1,'$.after'),0) ORDER BY seq LIMIT COALESCE(json_extract(?1,'$.limit'),200))),'[]')))

-- op: rec_export_pay
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT j FROM payment_attempts_json WHERE id>COALESCE(json_extract(?1,'$.after'),'') ORDER BY id LIMIT COALESCE(json_extract(?1,'$.limit'),100))),'[]')))

-- op: rec_export_pevents
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT json_object('seq',seq,'attempt_id',attempt_id,'at',at,'name',name,'detail',json(detail)) AS j FROM payment_events WHERE seq>COALESCE(json_extract(?1,'$.after'),0) ORDER BY seq LIMIT COALESCE(json_extract(?1,'$.limit'),200))),'[]')))

-- op: rec_export_cb
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT json_object('id',id,'checkout_id',checkout_id,'body',body,'source',source,'received_at',received_at,'dup_count',dup_count,'handled_at',handled_at) AS j FROM callback_inbox WHERE id>COALESCE(json_extract(?1,'$.after'),0) ORDER BY id LIMIT COALESCE(json_extract(?1,'$.limit'),100))),'[]')))

-- op: rec_export_kv
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json(j)) FROM (
 SELECT json_object('key',key,'value',json(value),'updated_at',updated_at) AS j FROM kra_kv WHERE key>COALESCE(json_extract(?1,'$.after'),'') ORDER BY key LIMIT COALESCE(json_extract(?1,'$.limit'),100))),'[]')))

-- op: rec_export_counters
SELECT json_object('rows',json(COALESCE((SELECT json_group_array(json_object('env',env,'bhf',bhf,'next',next)) FROM kra_counters),'[]')))

-- op: rec_import_docs
-- New invoices are added. An invoice that is already here is moved forward only if the file's copy is
-- newer and the local copy is not already accepted. Rows that cannot be added are handed back.
INSERT INTO fiscal_docs(id,local_ref,doc_type,env,bhf,invc_no,status,created_at,updated_at,data)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.local_ref'),json_extract(value,'$.doc_type'),json_extract(value,'$.env'),json_extract(value,'$.bhf'),json_extract(value,'$.invc_no'),json_extract(value,'$.status'),json_extract(value,'$.created_at'),json_extract(value,'$.updated_at'),json(json_extract(value,'$.data'))
 FROM json_each(?1,'$.rows') WHERE true
 ON CONFLICT DO NOTHING
;;
UPDATE fiscal_docs SET status=b.st,data=b.dt,updated_at=b.ua
 FROM (SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.status') AS st,json(json_extract(value,'$.data')) AS dt,json_extract(value,'$.updated_at') AS ua FROM json_each(?1,'$.rows')) AS b
 WHERE fiscal_docs.id=b.id AND fiscal_docs.status<>'accepted' AND b.ua>fiscal_docs.updated_at
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')),'conflicts',json(COALESCE((SELECT json_group_array(json(value)) FROM json_each(?1,'$.rows') e WHERE NOT EXISTS(SELECT 1 FROM fiscal_docs d WHERE d.id=json_extract(e.value,'$.id'))),'[]')))

-- op: rec_import_fevents
INSERT INTO fiscal_events(doc_id,at,name,detail)
 SELECT json_extract(e.value,'$.doc_id'),json_extract(e.value,'$.at'),json_extract(e.value,'$.name'),json(json_extract(e.value,'$.detail'))
 FROM json_each(?1,'$.rows') e
 WHERE EXISTS(SELECT 1 FROM fiscal_docs d WHERE d.id=json_extract(e.value,'$.doc_id'))
 AND NOT EXISTS(SELECT 1 FROM fiscal_events x WHERE x.doc_id=json_extract(e.value,'$.doc_id') AND x.at=json_extract(e.value,'$.at') AND x.name=json_extract(e.value,'$.name') AND json(x.detail)=json(json_extract(e.value,'$.detail')))
 ORDER BY CAST(json_extract(e.value,'$.seq') AS INTEGER)
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')),'unattached',(SELECT count(*) FROM json_each(?1,'$.rows') e WHERE NOT EXISTS(SELECT 1 FROM fiscal_docs d WHERE d.id=json_extract(e.value,'$.doc_id'))))

-- op: rec_import_pay
INSERT INTO payment_attempts(id,idem,sale_ref,checkout_id,status,created_at,updated_at,data)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.idem'),json_extract(value,'$.sale_ref'),json_extract(value,'$.checkout_id'),json_extract(value,'$.status'),json_extract(value,'$.created_at'),json_extract(value,'$.updated_at'),json(json_extract(value,'$.data'))
 FROM json_each(?1,'$.rows') WHERE true
 ON CONFLICT DO NOTHING
;;
UPDATE payment_attempts SET status=b.st,checkout_id=COALESCE(payment_attempts.checkout_id,b.co),data=b.dt,updated_at=b.ua
 FROM (SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.status') AS st,json_extract(value,'$.checkout_id') AS co,json(json_extract(value,'$.data')) AS dt,json_extract(value,'$.updated_at') AS ua FROM json_each(?1,'$.rows')) AS b
 WHERE payment_attempts.id=b.id AND payment_attempts.status NOT IN ('matched','settled') AND b.ua>payment_attempts.updated_at
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')),'conflicts',json(COALESCE((SELECT json_group_array(json(value)) FROM json_each(?1,'$.rows') e WHERE NOT EXISTS(SELECT 1 FROM payment_attempts p WHERE p.id=json_extract(e.value,'$.id'))),'[]')))

-- op: rec_import_pevents
INSERT INTO payment_events(attempt_id,at,name,detail)
 SELECT json_extract(e.value,'$.attempt_id'),json_extract(e.value,'$.at'),json_extract(e.value,'$.name'),json(json_extract(e.value,'$.detail'))
 FROM json_each(?1,'$.rows') e
 WHERE EXISTS(SELECT 1 FROM payment_attempts p WHERE p.id=json_extract(e.value,'$.attempt_id'))
 AND NOT EXISTS(SELECT 1 FROM payment_events x WHERE x.attempt_id=json_extract(e.value,'$.attempt_id') AND x.at=json_extract(e.value,'$.at') AND x.name=json_extract(e.value,'$.name') AND json(x.detail)=json(json_extract(e.value,'$.detail')))
 ORDER BY CAST(json_extract(e.value,'$.seq') AS INTEGER)
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')),'unattached',(SELECT count(*) FROM json_each(?1,'$.rows') e WHERE NOT EXISTS(SELECT 1 FROM payment_attempts p WHERE p.id=json_extract(e.value,'$.attempt_id'))))

-- op: rec_import_cb
INSERT INTO callback_inbox(checkout_id,body,source,received_at,dup_count,handled_at)
 SELECT json_extract(value,'$.checkout_id'),json_extract(value,'$.body'),json_extract(value,'$.source'),json_extract(value,'$.received_at'),COALESCE(json_extract(value,'$.dup_count'),0),json_extract(value,'$.handled_at')
 FROM json_each(?1,'$.rows') WHERE true
 ON CONFLICT(checkout_id,body) DO UPDATE SET handled_at=COALESCE(callback_inbox.handled_at,excluded.handled_at),dup_count=max(callback_inbox.dup_count,excluded.dup_count)
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')))

-- op: rec_import_kv
-- Item codes (item:...) are never given to two products. Keys starting recovery: belong to this computer and are not imported.
INSERT INTO kra_kv(key,value,updated_at)
 SELECT json_extract(e.value,'$.key'),json(json_extract(e.value,'$.value')),json_extract(e.value,'$.updated_at')
 FROM json_each(?1,'$.rows') e
 WHERE substr(json_extract(e.value,'$.key'),1,9)<>'recovery:'
 AND NOT EXISTS(SELECT 1 FROM kra_kv k WHERE k.key=json_extract(e.value,'$.key'))
 AND (substr(json_extract(e.value,'$.key'),1,5)<>'item:' OR NOT EXISTS(SELECT 1 FROM kra_kv k WHERE substr(k.key,1,5)='item:' AND json_extract(k.value,'$.cd')=json_extract(e.value,'$.value.cd')))
;;
UPDATE kra_kv SET value=json(b.v),updated_at=b.ua
 FROM (SELECT json_extract(value,'$.key') AS k,json_extract(value,'$.value') AS v,json_extract(value,'$.updated_at') AS ua FROM json_each(?1,'$.rows')) AS b
 WHERE kra_kv.key=b.k AND substr(b.k,1,5)<>'item:' AND substr(b.k,1,9)<>'recovery:' AND substr(b.k,1,7)<>'report:' AND b.ua>kra_kv.updated_at
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')),'skipped',json(COALESCE((SELECT json_group_array(json(value)) FROM json_each(?1,'$.rows') e
 WHERE substr(json_extract(e.value,'$.key'),1,9)<>'recovery:'
 AND (NOT EXISTS(SELECT 1 FROM kra_kv k WHERE k.key=json_extract(e.value,'$.key'))
  OR (substr(json_extract(e.value,'$.key'),1,5)='item:' AND json_extract((SELECT value FROM kra_kv k WHERE k.key=json_extract(e.value,'$.key')),'$.cd') IS NOT json_extract(e.value,'$.value.cd')))),'[]')))

-- op: rec_import_counters
INSERT INTO kra_counters(env,bhf,next)
 SELECT json_extract(value,'$.env'),json_extract(value,'$.bhf'),json_extract(value,'$.next') FROM json_each(?1,'$.rows') WHERE true
 ON CONFLICT(env,bhf) DO UPDATE SET next=max(kra_counters.next,excluded.next)
;;
SELECT json_object('rows',json_array_length(json_extract(?1,'$.rows')))

-- op: rec_import_finish
-- After a merge no counter may sit at or below the highest invoice number that exists.
INSERT INTO kra_counters(env,bhf,next)
 SELECT env,bhf,max(invc_no)+1 FROM fiscal_docs WHERE true GROUP BY env,bhf
 ON CONFLICT(env,bhf) DO UPDATE SET next=max(kra_counters.next,excluded.next)
;;
SELECT json_object('counters',json(COALESCE((SELECT json_group_array(json_object('env',env,'bhf',bhf,'next',next)) FROM kra_counters),'[]')))

-- op: kra_counter_raise
-- The next invoice number can only be raised, and not by more than a million at once (it can never be lowered again).
INSERT INTO kra_counters(env,bhf,next)
 SELECT json_extract(?1,'$.env'),json_extract(?1,'$.bhf'),json_extract(?1,'$.to')
 WHERE json_extract(?1,'$.to')>=1 AND json_extract(?1,'$.to')<=COALESCE((SELECT next FROM kra_counters WHERE env=json_extract(?1,'$.env') AND bhf=json_extract(?1,'$.bhf')),1)+1000000
 ON CONFLICT(env,bhf) DO UPDATE SET next=max(kra_counters.next,excluded.next)
;;
SELECT json_object('changed',changes(),'next',(SELECT next FROM kra_counters WHERE env=json_extract(?1,'$.env') AND bhf=json_extract(?1,'$.bhf')))
