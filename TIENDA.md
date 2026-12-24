# Tienda DDD — guía completa

La web es estática (GitHub Pages). La tienda es un Worker de Cloudflare (`api/`) con base de datos D1 que cobra con **Stripe Checkout** (tarjeta, Apple Pay, Google Pay). Miya gestiona pedidos, stock y precios desde **`admin.html`**.

Mientras `api` esté vacío en `js/shop-config.js`, la web funciona como archivo: no aparece la bolsa ni los precios.

```
web (GitHub Pages) ── /api/products ──▶ Worker ──▶ D1 (productos, tallas, stock, pedidos)
  bolsa ── /api/checkout ──▶ reserva stock 30 min ──▶ Stripe Checkout ──▶ gracias.html
                     ◀── webhook pagado/caducado ── Stripe
  admin.html ── /api/admin/* (ADMIN_TOKEN) ──▶ pedidos, enviar, stock, precios
  cron cada 15 min ──▶ revisa pagos sin webhook y libera stock abandonado
```

## Qué hace la tienda

| | |
|---|---|
| **Compra** | Ficha con talla, guía de tallas, envíos y devoluciones. Bolsa con zona de envío (España / UE). Pago en Stripe. Página de gracias con nº de pedido (#1001, #1002…). |
| **Stock** | Se reserva al abrir el pago. Si no se paga en 30 min vuelve solo. Dos personas no pueden comprar la última unidad. Nunca se muestra "quedan X". |
| **Precios** | Siempre desde la base de datos. El navegador no puede cambiarlos. |
| **Anti-abuso** | Máximo 3 pagos abiertos por visitante, para que nadie bloquee todo el drop. |
| **Pedidos** | Panel `admin.html`: por enviar / enviados, dirección, teléfono, **marcar enviado con transportista y nº de seguimiento**. |
| **Emails** | Stripe manda el recibo. Opcional con Resend y el dominio: confirmación con la marca, aviso a Miya de cada pedido y email de "enviado" con el seguimiento. |
| **Fiabilidad** | Si un webhook de Stripe se pierde, el cron lo arregla en 15 min. |
| **Enlaces** | `…/#p01` abre directamente esa prenda (para Instagram). |
| **SEO** | Título, descripción, imagen para compartir (`assets/og.jpg`), favicon, datos de producto para Google, `sitemap.xml`, `robots.txt`, 404. |
| **Legal** | `legal.html`: aviso legal, condiciones, envíos/devoluciones (14 días), privacidad y cookies. **Plantilla a rellenar.** |

## Archivos

| Archivo | Qué es |
|---|---|
| `api/src/index.js` | Worker: catálogo, checkout, webhook, cron, emails, admin |
| `api/migrations/` | Tablas de la base de datos |
| `api/seed.sql` | Productos iniciales (⚠️ precios y stock provisionales). **Solo para el primer arranque: reinicia el stock.** |
| `api/wrangler.jsonc` | URL de la web, envíos, emails, cron |
| `api/test/flow.mjs` | 94 pruebas automáticas con Stripe y Resend simulados (`npm test`) |
| `js/shop-config.js` | Interruptor de la tienda, plazo de envío, días de devolución |
| `js/data.js` | Textos y fotos de cada prenda, **guías de tallas** (`SIZE_GUIDES`), email e Instagram (`CONFIG`) |
| `js/shop.js`, `css/shop.css` | Bolsa, tallas, ficha de compra |
| `admin.html` | Panel de Miya |
| `citas.html`, `js/citas.js` | Reserva de citas en el showroom |
| `gracias.html`, `legal.html`, `404.html` | Páginas sueltas |
| `tools/set-domain.mjs` | Cambia todo al dominio de un golpe |
| `tools/check-launch.mjs` | Revisión antes de lanzar: dice qué falta |
| `tools/bump-version.mjs` | Ejecutar antes de cada commit: obliga a los navegadores a cargar el CSS/JS nuevo |

---

## 1 · Puesta en marcha (sin dominio todavía)

Las cuentas son de Miya, y el login lo hacéis vosotros.

**Stripe** (stripe.com, a nombre de Miya, con sus datos fiscales y su IBAN):
1. En Settings → Payment methods, activar **Cards, Apple Pay y Google Pay** y desactivar el resto. Con Checkout no hace falta la licencia de Apple ni verificar el dominio.
2. En Settings → Emails, activar los recibos al cliente y el aviso de pagos correctos.
3. Empezar en **modo test** (claves `sk_test_…`).

**Cloudflare** (cuenta gratuita):
```bash
cd api
npm install
npx wrangler login
npx wrangler d1 create ddd-shop          # copia el database_id en api/wrangler.jsonc
npm run db:remote                        # crea las tablas
npm run seed:remote                      # carga el Drop 01 (solo la primera vez)
npx wrangler secret put STRIPE_SECRET_KEY     # sk_test_… ahora, sk_live_… al lanzar
npx wrangler secret put ADMIN_TOKEN           # contraseña larga (16+ caracteres) para admin.html
npm run deploy                                # imprime https://ddd-shop-api.<cuenta>.workers.dev
```

**Webhook** (en Stripe → Developers → Webhooks → Add endpoint):
- URL: `https://ddd-shop-api.<cuenta>.workers.dev/api/webhook`
- Eventos: `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- Guardar el secreto: `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (`whsec_…`)

**Encender la tienda en la web:**
```bash
node tools/set-domain.mjs --api https://ddd-shop-api.<cuenta>.workers.dev
node tools/check-launch.mjs
git add -A && git commit -m "Shop on" && git push
```

Después, entra en `…/admin.html` con el ADMIN_TOKEN y pon los **precios y el stock reales**.

## 2 · Cuando compréis el dominio

```bash
node tools/set-domain.mjs tudominio.com
```

Eso deja cambiado el `CNAME`, la URL de la API, la configuración del Worker, el remitente de los emails, las URLs de SEO, el sitemap, el robots y la 404, e imprime estos pasos:

1. **Cloudflare** → Add a domain → tu dominio (plan Free). En **Namecheap** → Domain List → Manage → Nameservers → *Custom DNS*, pegar los 2 nameservers de Cloudflare.
2. **Cloudflare → DNS**: los 4 registros `A` de GitHub Pages y `CNAME www → danielcs94.github.io`, todos con la nube gris (DNS only).
3. `cd api && npm run deploy` crea `api.tudominio.com` para el Worker automáticamente.
4. Hacer commit y push. En GitHub → Settings → Pages → Custom domain → tu dominio → *Enforce HTTPS*.
5. **Stripe** → Webhooks: cambiar la URL a `https://api.tudominio.com/api/webhook`.
6. **Email** (opcional):
   - Cloudflare → Email Routing → `hello@tudominio.com` → reenviar al Gmail de Miya.
   - Para los emails de pedido: crear cuenta en resend.com, añadir el dominio y poner en Cloudflare los registros DNS que te da.
   - Después ejecutar `npx wrangler secret put RESEND_API_KEY` y rellenar `SHOP_EMAIL` en `api/wrangler.jsonc`.
7. Ejecutar `node tools/check-launch.mjs` hasta que no marque nada bloqueante (✗).

## 3 · Antes de vender de verdad

`node tools/check-launch.mjs` revisa todo esto:

- [ ] Precios y stock reales (en `admin.html`).
- [ ] Medidas en `SIZE_GUIDES` (`js/data.js`).
- [ ] `legal.html` sin huecos `[ ]`, revisado por una gestoría.
- [ ] Email e Instagram en `CONFIG` (`js/data.js`).
- [ ] Vest (P11) y Grandma's Tablecloth Jean (P12): añadir fotos y textos a `PIECES` en `js/data.js` y activarlos en `admin.html`.
- [ ] Un pedido de prueba completo en modo test (tarjeta `4242 4242 4242 4242`), marcarlo como enviado y comprobar los emails.
- [ ] Cambiar a `sk_live_…`, crear el webhook también en modo live con su `whsec_` y hacer un pedido real pequeño con reembolso.

## Día a día (Miya)

- **Llega un pedido:** aviso de Stripe (y de Resend si está activo). En `admin.html` → Pedidos → *Por enviar* está la dirección.
- **Lo envía:** pone el transportista y el seguimiento → *Marcar enviado*. Si los emails están activos, el cliente recibe el aviso.
- **Devolución o cancelación:** el cliente la pide en `devolucion.html` (nº de pedido + email) y sale en `admin.html` → *Devoluciones*. Ahí mismo se reembolsa, entero o una parte, y se suma al stock. Los reembolsos hechos en Stripe también llegan al panel (cron, 15 min).
- **Códigos de descuento** (`admin.html` → *Descuentos*): en % o en €, para toda la compra, un producto o a partir de un importe. Se escriben en la bolsa, uno por compra, y no descuentan el envío. Si ya se ha usado, se apaga en vez de borrarse.
- **Citas** (`citas.html`): el cliente elige hora y paga 20 €; la hora se bloquea mientras paga y se confirma sola. En `admin.html` → *Citas* se cierran horas o días, se cambia una cita o se cancela (si cancela el cliente pierde los 20 €; si cancela la marca, se le devuelven). Horario, precio y antelación: variables `APPOINTMENT_*` en `api/wrangler.jsonc`. La dirección es el secreto `APPOINTMENT_ADDRESS` (`npx wrangler secret put APPOINTMENT_ADDRESS`): no escribirla nunca en el repositorio, que es público. Sin ella, las citas quedan cerradas.
- **Correos** (necesitan `RESEND_API_KEY`): pedido, envío, devolución solicitada y reembolso. Si uno falla, el cron lo reintenta; `admin.html` avisa y tiene un botón de prueba.
- **Nuevo drop:** añadir las prendas a `PIECES` (`js/data.js`) y los productos y tallas en la base de datos (con `admin.html` para tallas y precio, o una línea en `seed.sql` ejecutada con `wrangler d1 execute`).

## Probar en local

```bash
cd api
cp .dev.vars.example .dev.vars   # para npm test, usa los valores de la cabecera de test/flow.mjs
npm run db:local
npx wrangler dev --port 8787 --test-scheduled
npm test                         # en otra terminal: 26 pruebas
```

La web en `http://localhost:5196` se conecta sola a la API local.
