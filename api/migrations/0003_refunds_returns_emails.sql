-- Refunds: Stripe is the source of truth; refunded_cents mirrors what it has given back
ALTER TABLE orders ADD COLUMN payment_intent TEXT;
ALTER TABLE orders ADD COLUMN refunded_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN refunded_at TEXT;
ALTER TABLE orders ADD COLUMN restocked INTEGER NOT NULL DEFAULT 0;  -- 1 = the items went back to stock
-- Returns / cancellations asked for by the buyer (devolucion.html)
ALTER TABLE orders ADD COLUMN return_status TEXT;                    -- NULL | requested | closed
ALTER TABLE orders ADD COLUMN return_reason TEXT;
ALTER TABLE orders ADD COLUMN return_at TEXT;
CREATE INDEX orders_payment_intent ON orders(payment_intent);

-- Every email is written here first, then sent; the cron retries the ones that failed
CREATE TABLE emails (
  key        TEXT PRIMARY KEY,              -- order:kind[:ref] → the same email is never sent twice
  order_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  data_json  TEXT,
  status     TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed
  attempts   INTEGER NOT NULL DEFAULT 0,
  error      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at    TEXT
);
CREATE INDEX emails_status ON emails(status);
CREATE INDEX emails_order ON emails(order_id);
