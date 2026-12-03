-- Fulfilment + anti-abuse
ALTER TABLE orders ADD COLUMN fulfillment TEXT NOT NULL DEFAULT 'unfulfilled'; -- unfulfilled | shipped
ALTER TABLE orders ADD COLUMN carrier TEXT;
ALTER TABLE orders ADD COLUMN tracking TEXT;
ALTER TABLE orders ADD COLUMN shipped_at TEXT;
ALTER TABLE orders ADD COLUMN zone TEXT;
ALTER TABLE orders ADD COLUMN ip_hash TEXT;
ALTER TABLE orders ADD COLUMN number INTEGER;  -- human order number: 1001, 1002…
CREATE INDEX orders_ip ON orders(ip_hash, created_at);
CREATE UNIQUE INDEX orders_number ON orders(number);
