-- DROP 01. Prices confirmed 12.12: jacket €200, pants €190, both €380 (set discount lives in the Worker: SET_OFF_CENTS).
-- ⚠️ STOCK IS STILL A PLACEHOLDER — Miya must confirm sizes and units before going live.
-- Re-running this file resets products and stock (orders are kept).
DELETE FROM variants;
DELETE FROM products;

INSERT INTO products (code, name, price_cents, active, sort) VALUES
  ('P01', 'The Muji Jacket',              20000, 1, 1),
  ('P02', 'The Muji Pants',               19000, 1, 2),
  ('P11', 'The Muji Vest',                15000, 0, 3),  -- off until there are photos
  ('P12', 'Your Grandma''s Tablecloth Jean', 19000, 0, 4); -- off until there are photos

INSERT INTO variants (sku, product_code, size, stock, sort) VALUES
  ('P01-S',  'P01', 'S',  999, 1), ('P01-M',  'P01', 'M',  999, 2), ('P01-L',  'P01', 'L',  999, 3),
  ('P02-36', 'P02', '36', 999, 1), ('P02-38', 'P02', '38', 999, 2), ('P02-40', 'P02', '40', 999, 3), ('P02-42', 'P02', '42', 999, 4), ('P02-44', 'P02', '44', 999, 5), ('P02-46', 'P02', '46', 999, 6),
  ('P11-S',  'P11', 'S',  1, 1), ('P11-M',  'P11', 'M',  1, 2), ('P11-L',  'P11', 'L',  1, 3),
  ('P12-28', 'P12', '28', 1, 1), ('P12-30', 'P12', '30', 1, 2), ('P12-32', 'P12', '32', 1, 3);
