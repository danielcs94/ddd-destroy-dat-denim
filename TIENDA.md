# Tienda DDD — Stripe + Cloudflare Worker + D1

La web sigue siendo estática (GitHub Pages). La tienda es un Worker pequeño (`api/`) que guarda productos, tallas, stock y pedidos en D1 y cobra con **Stripe Checkout** (tarjeta, Apple Pay, Google Pay).

Mientras `SHOP.api` esté vacío en `js/shop-config.js`, la web funciona como archivo, igual que ahora. Cuando apunta a la API, aparecen la bolsa, los precios y las tallas.

```
web (GitHub Pages)  ──GET /api/products──▶  Worker (Cloudflare)  ──▶  D1: products, variants, orders
   bolsa (localStorage) ──POST /api/checkout──▶  reserva stock 30 min ──▶ Stripe Checkout
                                                 ◀── webhook: pagado / caducado ── Stripe
   gracias.html ◀── redirección de Stripe
```

## Cómo funciona

- **Precios:** salen siempre de D1. El navegador solo manda `sku + cantidad`, así que nadie puede cambiar el precio.
- **Stock:** al abrir el pago se **reservan** las unidades durante 30 minutos. Pueden pasar tres cosas:
  - Si paga, el pedido pasa a `paid`.
  - Si no paga, Stripe avisa (`checkout.session.expired`) y el stock vuelve.
  - Dos personas no pueden comprar la última unidad a la vez.
- **Lo que ve el cliente:** la web nunca muestra cuántas unidades quedan, solo si una talla está agotada. No hay mensajes de urgencia.
- **Envío:** el cliente elige "Spain" o "EU" en la bolsa, y Stripe solo acepta direcciones de esa zona. Las tarifas se definen en `api/wrangler.jsonc` (`SHIPPING_ES_CENTS`, `SHIPPING_EU_CENTS`, `SHIPPING_FREE_FROM_CENTS`).
- **Pedidos y emails:** Miya ve cada venta en el panel de Stripe, con email, dirección y teléfono. Stripe manda el recibo al cliente si está activado en Settings → Emails. También se puede consultar `GET /api/admin/orders` con el `ADMIN_TOKEN`.

## Archivos

| Archivo | Qué es |
|---|---|
| `api/src/index.js` | El Worker: catálogo, checkout, webhook, pedido, admin |
| `api/migrations/0001_init.sql` | Tablas |
| `api/seed.sql` | **Productos, precios, tallas y stock del Drop 01** (⚠️ provisionales) |
| `api/wrangler.jsonc` | Configuración: URL de la web, orígenes, envíos |
| `js/shop-config.js` | Interruptor de la tienda (`api: ""` = apagada) |
| `js/shop.js`, `css/shop.css` | Bolsa, tallas, botón de compra |
| `gracias.html` | Página tras pagar |
| `legal.html` | Aviso legal, condiciones, envíos/devoluciones, privacidad, cookies (**plantilla a rellenar**) |
| `tools/set-domain.mjs` | Cambia todo al dominio de un golpe |

## Probar en local

```bash
cd api
npm install
cp .dev.vars.example .dev.vars        # poner sk_test_... de Stripe
npm run db:local                      # crea las tablas y carga seed.sql
npm run dev                           # API en http://localhost:8787
```

Abre la web en `http://localhost:5196`. En localhost se conecta sola a la API local. Para que lleguen los webhooks en local, usa la [Stripe CLI](https://docs.stripe.com/stripe-cli) con `npm run stripe:listen` y copia el `whsec_...` que imprime en `.dev.vars`.

Tarjeta de prueba de Stripe: `4242 4242 4242 4242`, cualquier fecha futura y cualquier CVC.

## Puesta en marcha (antes de tener dominio)

Lo hacéis Miya o tú con vuestras cuentas.

1. **Stripe:** crear una cuenta a nombre de Miya.
   - En Settings → Payment methods, activar **Cards, Apple Pay y Google Pay**.
   - Con Checkout alojado no hace falta la licencia de Apple ni verificar el dominio.
   - Desactivar los métodos que no queráis.
2. **Cloudflare:**
   ```bash
   cd api
   npx wrangler login
   npx wrangler d1 create ddd-shop          # copia el database_id en wrangler.jsonc
   npm run db:remote && npm run seed:remote
   npx wrangler secret put STRIPE_SECRET_KEY      # sk_test_... primero, sk_live_... al lanzar
   npx wrangler secret put ADMIN_TOKEN            # cualquier contraseña larga
   npm run deploy                                  # imprime https://ddd-shop-api.<cuenta>.workers.dev
   ```
3. **Webhook en Stripe:**
   - En Developers → Webhooks → Add endpoint, poner la URL `https://ddd-shop-api.<cuenta>.workers.dev/api/webhook`.
   - Eventos: `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`.
   - Guardar el secreto con `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (`whsec_...`).
4. **Encender la tienda:** ejecutar `node tools/set-domain.mjs --api https://ddd-shop-api.<cuenta>.workers.dev` y después hacer commit y push.

## Cuando compréis el dominio

```bash
node tools/set-domain.mjs destroydatdenim.com
cd api && npm run deploy
```

El script deja escritos el `CNAME`, la URL de la API y la configuración del Worker, e imprime los DNS que hay que poner:

- Cloudflare como DNS del dominio de Namecheap.
- Registros A y CNAME hacia GitHub Pages.
- `api.<dominio>` asignado automáticamente al Worker.

Después hay que cambiar la URL del webhook en Stripe y activar HTTPS en GitHub Pages.

## Antes de vender de verdad

- [ ] Precios, tallas y stock reales en `api/seed.sql` y `npm run seed:remote`. **Ojo: el seed reinicia el stock.** Para ajustes sueltos usa `POST /api/admin/stock`.
- [ ] Fotos y textos del Vest (P11) y del Grandma's Tablecloth Jean (P12): añadirlos a `PIECES` en `js/data.js` y ponerlos `active = 1`.
- [ ] Rellenar `legal.html` (titular, NIF, dirección, email, plazos) y que lo revise una gestoría.
- [ ] Email e Instagram en `CONFIG` (`js/data.js`).
- [ ] Hacer un pedido de prueba con `sk_test`. Después cambiar a `sk_live_...` y crear el webhook también en modo live.
