-- Private showroom appointments. slot = Madrid local time, 'YYYY-MM-DDTHH:MM'
CREATE TABLE appointments (
  id             TEXT PRIMARY KEY,
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | expired | cancelled
  slot           TEXT NOT NULL,
  name           TEXT NOT NULL,
  email          TEXT,
  phone          TEXT,
  fee_cents      INTEGER NOT NULL,
  stripe_session TEXT UNIQUE,
  payment_intent TEXT,
  refunded_cents INTEGER NOT NULL DEFAULT 0,
  ip_hash        TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The database itself refuses two live bookings for the same hour
CREATE UNIQUE INDEX appointments_live_slot ON appointments(slot) WHERE status IN ('pending', 'paid');
CREATE INDEX appointments_payment_intent ON appointments(payment_intent);

-- Closed from the panel: a whole day ('YYYY-MM-DD') or one hour ('YYYY-MM-DDTHH:MM')
CREATE TABLE appointment_blocks (slot TEXT PRIMARY KEY);
