-- Discount codes, created in admin.html
CREATE TABLE discounts (
  code         TEXT PRIMARY KEY,                -- always upper case
  kind         TEXT NOT NULL CHECK (kind IN ('percent', 'fixed')),
  value        INTEGER NOT NULL CHECK (value > 0),  -- percent: 1–100 · fixed: cents off the order, once
  scope        TEXT NOT NULL CHECK (scope IN ('all', 'product', 'min')),
  product_code TEXT,                            -- scope = product (checked by the Worker)
  min_cents    INTEGER NOT NULL DEFAULT 0,      -- scope = min: garments in the bag, without shipping
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE orders ADD COLUMN discount_code TEXT;
ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
CREATE INDEX orders_discount ON orders(discount_code);
