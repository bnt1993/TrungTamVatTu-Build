
CREATE TABLE IF NOT EXISTS deleted_user_ids(id TEXT PRIMARY KEY COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,hash TEXT NOT NULL,role TEXT NOT NULL,scope TEXT NOT NULL DEFAULT '',active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid TEXT NOT NULL,exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stock(material TEXT,plant TEXT,sloc TEXT,cat TEXT,batch TEXT,sp TEXT,spno TEXT,descr TEXT,stype TEXT,bin TEXT,qty REAL,uom TEXT,gr TEXT);
CREATE INDEX IF NOT EXISTS ix_bin ON stock(bin);
CREATE INDEX IF NOT EXISTS ix_bin_nocase ON stock(bin COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS ix_mat ON stock(material);
CREATE INDEX IF NOT EXISTS ix_stock_bin_uom ON stock(material,bin,COALESCE(uom,''));
CREATE INDEX IF NOT EXISTS ix_gr ON stock(gr);
CREATE INDEX IF NOT EXISTS ix_sessions_uid ON sessions(uid);
CREATE INDEX IF NOT EXISTS ix_sessions_exp ON sessions(exp);
CREATE TABLE IF NOT EXISTS imports(id INTEGER PRIMARY KEY AUTOINCREMENT,file TEXT,rows INTEGER,uid TEXT,at TEXT);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL);


    CREATE TABLE IF NOT EXISTS usage_history(
      key TEXT PRIMARY KEY, material TEXT NOT NULL, plant TEXT NOT NULL, sloc TEXT NOT NULL,
      doc TEXT NOT NULL, item TEXT NOT NULL, year TEXT NOT NULL, posting TEXT NOT NULL, movement TEXT NOT NULL,
      descr TEXT NOT NULL, qty REAL NOT NULL, uom TEXT NOT NULL, cost TEXT NOT NULL, order_no TEXT NOT NULL, po TEXT NOT NULL, text TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_usage_material ON usage_history(material,posting DESC);
    CREATE INDEX IF NOT EXISTS ix_usage_group ON usage_history(material,plant,sloc,posting);
    CREATE TABLE IF NOT EXISTS repair_usage(
      key TEXT PRIMARY KEY, material TEXT NOT NULL, equipment TEXT NOT NULL, model TEXT NOT NULL,
      repair TEXT NOT NULL, cost TEXT NOT NULL, closed TEXT NOT NULL, qty REAL NOT NULL, repair_text TEXT NOT NULL, location TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_repair_material ON repair_usage(material,equipment,closed DESC);
    CREATE INDEX IF NOT EXISTS ix_repair_equipment ON repair_usage(equipment,material);
    CREATE INDEX IF NOT EXISTS ix_stock_material_group ON stock(material,plant,sloc,bin);
    CREATE TABLE IF NOT EXISTS usage_imports(
      id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,file TEXT NOT NULL,rows INTEGER NOT NULL,
      added INTEGER NOT NULL,updated INTEGER NOT NULL,unchanged INTEGER NOT NULL,uid TEXT NOT NULL,at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_usage_import_kind ON usage_imports(kind,id DESC);
  

    CREATE TABLE IF NOT EXISTS database_payloads(hash TEXT PRIMARY KEY,payload BLOB NOT NULL,bytes INTEGER NOT NULL,raw_bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS database_batches(
      id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,file TEXT NOT NULL,uid TEXT NOT NULL,scope TEXT NOT NULL,at TEXT NOT NULL,rows INTEGER NOT NULL,
      added INTEGER NOT NULL,updated INTEGER NOT NULL,unchanged INTEGER NOT NULL,zeroed INTEGER NOT NULL,missing INTEGER NOT NULL,baseline INTEGER NOT NULL,
      payload_hash TEXT NOT NULL REFERENCES database_payloads(hash));
    CREATE INDEX IF NOT EXISTS ix_database_batches_source ON database_batches(source,id DESC);
    CREATE INDEX IF NOT EXISTS ix_database_batches_uid ON database_batches(uid,scope,id DESC);
    CREATE TABLE IF NOT EXISTS database_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  
CREATE TABLE IF NOT EXISTS material_requests(
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, material TEXT NOT NULL,
    bin TEXT NOT NULL, uom TEXT NOT NULL, qty REAL NOT NULL CHECK(qty>0), created TEXT NOT NULL,
    confirmed_by TEXT, confirmed_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_requests_owner ON material_requests(owner,id);
CREATE INDEX IF NOT EXISTS ix_requests_pending ON material_requests(bin,id) WHERE confirmed_by IS NULL;

-- Keep the receipt even when a request is subsequently deleted. A late retry
-- must not recreate it. Existing requests need no backfill.
CREATE TABLE IF NOT EXISTS request_receipts(
    owner TEXT NOT NULL, client_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
    request_id INTEGER NOT NULL, PRIMARY KEY(owner,client_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS stock_searches(
    id INTEGER PRIMARY KEY, owner TEXT NOT NULL, filters TEXT NOT NULL, searched TEXT NOT NULL,
    UNIQUE(owner,filters)
);

CREATE TABLE IF NOT EXISTS material_prices(
    key TEXT PRIMARY KEY NOT NULL,
    unit_price REAL NOT NULL CHECK(unit_price>=0)
);

CREATE TABLE IF NOT EXISTS material_planning(
    key TEXT PRIMARY KEY NOT NULL,
    order_type TEXT NOT NULL,
    min_lot_size REAL,
    reorder_point REAL,
    part_no TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions(
    endpoint TEXT PRIMARY KEY NOT NULL,
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_push_subscriptions_uid ON push_subscriptions(uid);
CREATE TABLE IF NOT EXISTS push_outbox(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES material_requests(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
    next_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(request_id,endpoint)
);
CREATE INDEX IF NOT EXISTS ix_push_outbox_next ON push_outbox(next_ms,id);

CREATE TABLE IF NOT EXISTS password_requests(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL REFERENCES users(id),
    created TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','changed')),
    handled_by TEXT, handled_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_password_pending ON password_requests(uid) WHERE state='pending';

CREATE TABLE IF NOT EXISTS cart_receipts(
    owner TEXT NOT NULL, client_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
    cart_id INTEGER NOT NULL, PRIMARY KEY(owner,client_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS session_presence(
    token TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE, seen INTEGER NOT NULL
);

-- LX02 workbooks found in the chosen folder.
CREATE TABLE IF NOT EXISTS auto_imports(
    id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('pending','done','failed','rejected')),
    detail TEXT NOT NULL DEFAULT '', stats TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL, at TEXT NOT NULL, handled_by TEXT,
    modified INTEGER NOT NULL, import_id INTEGER
);

-- What the warehouse did with a request, for the person who sent it.
CREATE TABLE IF NOT EXISTS request_notices(
    uid TEXT NOT NULL, key TEXT NOT NULL, slip TEXT NOT NULL, message TEXT NOT NULL,
    at TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,key)
) WITHOUT ROWID;
-- Favourite materials (star) and out-of-stock materials to report when they return (watch).
CREATE TABLE IF NOT EXISTS material_marks(
    owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('star','watch')), material TEXT NOT NULL,
    PRIMARY KEY(owner,kind,material)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS request_templates(
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, name TEXT NOT NULL,
    note TEXT NOT NULL, items TEXT NOT NULL, updated TEXT NOT NULL, UNIQUE(owner,name)
);
