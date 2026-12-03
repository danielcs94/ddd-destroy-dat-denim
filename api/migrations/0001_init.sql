-- Products: one row per garment. code matches PIECES[].code in js/data.js
CREATE TABLE products (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  active      INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0
);

-- Variants: one row per size. stock already discounts units held by open checkouts
CREATE TABLE variants (
  sku          TEXT PRIMARY KEY,
  product_code TEXT NOT NULL REFERENCES products(code),
  size         TEXT NOT NULL,
  stock        INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  sort         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX variants_product ON variants(product_code);

-- Orders: created as 'pending' when checkout opens; Stripe webhook sets 'paid' or 'expired'
CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | expired | cancelled
  stripe_session  TEXT UNIQUE,
  items_json      TEXT NOT NULL,                     -- [{sku, name, size, qty, price_cents}]
  subtotal_cents  INTEGER NOT NULL,
  total_cents     INTEGER,
  email           TEXT,
  shipping_json   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX orders_status ON orders(status);
