<!-- fleet-develop:start -->
## Integración de cambios

Comprueba `gh variable get FLEET_DEVELOP --repo CAPDESIS/jorgesalgadomiranda_landing` y las ramas remotas.
En modo `active`, crea tu rama desde `origin/develop` y dirige allí cada PR ordinario.
Prueba localmente el cambio y la regresión. Adjunta comandos y resultados al PR.
Espera el job `Verify integration diff` correcto para la base y cabecera vigentes.
Usa `safe-merge.sh` con squash para entrar a develop. Nunca despliegues desde esa rama.

El supervisor forma un lote diario o al reunir diez cambios. Reserva
`fleet-release/` para el supervisor. La promoción requiere la suite completa sobre
el candidato, merge con historial, CI del push exacto y comprobación de la entrega.
Corrige en develop con una regresión. Ante un fallo persistente detén la promoción.
No relajes pruebas, no compres capacidad y no publiques en tiendas por este flujo.

Durante el piloto conserva la ruta de entrega anterior para el trabajo ordinario.
Si el estado es desconocido o contradictorio, consulta al supervisor antes de integrar.
<!-- fleet-develop:end -->

# Jorge Salgado Miranda Landing Page

Personal portfolio and consulting lead-generation site at `https://jorgesalgadomiranda.com/` (`CAPDESIS/jorgesalgadomiranda_landing`). Zero-build static HTML/CSS/vanilla JS paired with a same-origin PHP contact proxy.

See the workspace root `AGENTS.md` for workspace defaults, [`README.md`](README.md) for overview/forking, [`MASTER_SPEC.md`](MASTER_SPEC.md) for current architecture evidence, and [`HANDOFF.md`](HANDOFF.md) for historical session logs.

## Architecture and runtime notes

- **Frontend:** zero-build static `index.html`, `404.html`, `legal/*.html`, `cv/*.html`, `assets/styles.css`, `assets/i18n.js` (343 ES/EN keys in parity), and browser modules under `assets/js/`.
- **Contact backend (`PHP 8.4+`):** `api/contact.php` + `api/lib/{bootstrap-env,contact-validator,rate-limit,turnstile,resend-mail}.php`.
  - **Resend is the only mail transport** (fleet policy; no SMTP fallback). Returns `503` fail-closed if `RESEND_API_KEY` or `RESEND_FROM` is missing.
  - Includes honeypot (`botcheck`), file-backed per-IP rate limiting (`429`), field/disposable-domain validation (`400`), and optional Cloudflare Turnstile verification (`400`/`403`, enforced automatically when `TURNSTILE_SECRET_KEY` is present in env or `api/secrets.php`).
  - Live secrets are never committed; `deploy.yml` writes gitignored `api/secrets.php` from GitHub Secrets (`scripts/write-contact-secrets.py`), and `.htaccess` denies HTTP access to `api/secrets.php`, `api/secrets.example.php`, `api/lib/`, and dotfiles.
- **Shared UI library (`capdesis-ui`):** This personal static site has **zero runtime dependencies** on `capdesis-ui` (`@capdesis/ui-astro` or `capdesis_ui`). Do not add `capdesis-ui` pins here unless the site is intentionally migrated to Astro/React; see `capdesis-ui/CONSUMPTION.md` for active fleet pins (`CapdesisWebLanding`, `Formulae`, Flutter apps).

## Style and hygiene rules

- **Zero em-dashes or en-dashes (CI-enforced in `assets/js` and `tests`):** Avoid em-dash (`U+2014`) and en-dash (`U+2013`) characters in `assets/js/`, `tests/`, new code, and Markdown documentation; use ASCII `-` or `:` instead. `.github/workflows/test.yml` enforces this strictly in `assets/js` and `tests` (existing locked strings such as the `api/contact.php` email subject asserted by `scripts/test-contact-api.php` are preserved until intentionally migrated together).
- **Single-source excludes & asset stamping:** Never maintain a second exclude list or manual asset-version list. Production excludes live in `.github/workflows/deploy.yml` (`exclude: |`) and are mirrored locally via `scripts/prune-excluded.py`; `?v=` cache-busting (release SHA for css/js, file hash for images/fonts) runs via `scripts/stamp-assets.py`.
- **No secrets or real analytics tokens in git:** Keep `YOUR_UMAMI_WEBSITE_ID`, `YOUR_CF_BEACON_TOKEN`, and `YOUR_POSTHOG_KEY` placeholders in `index.html`; `deploy.yml` substitutes them at deploy time.

## CI/CD and deploy policy

- **Public-repo runner policy:** Because `CAPDESIS/jorgesalgadomiranda_landing` is a **public** repository, every workflow (`ci.yml`, `test.yml`, `gitleaks.yml`, `release-policy.yml`, `deploy.yml`) MUST run on GitHub-hosted `ubuntu-latest` runners, never on self-hosted fleet runners (`CAPDESIS/CapLiving#525` containment; enforced by `tests/ci-hygiene.test.ts` and `.github/workflows/release-policy.yml`).
- **Manual promotion only:** Production deploys run exclusively via `workflow_dispatch` on `.github/workflows/deploy.yml` with an exact 40-char `release_sha` on `origin/main` and `confirm_no_p0_p1_alerts=yes`. Automated gates (`scripts/deploy-gates.py`) verify green `CI`, `test`, and `gitleaks` push runs on `main` and a valid `/version.json` rollback point.

For sitemap checks, use a complete Git checkout (fetch-depth 0 in CI). Set lastmod when a listed page changes. A batch promotion date alone does not change a page.

## Local commands

```bash
bun install --frozen-lockfile   # install devDependencies (@happy-dom/global-registrator)
bun run dev                     # local static preview (bunx serve . -l 3000)
bun run lint                    # python3 scripts/validate-static-site.py
bun run build                   # python3 scripts/validate-static-site.py (no bundler)
bun run check:assets            # python3 scripts/check-local-assets.py
bun run test:assets             # check-asset-integrity.py + bun test tests/asset-integrity.test.ts
bun test --coverage             # full Bun suite (>= 85% line coverage gate in bunfig.toml)
bun run test:contact            # php scripts/test-contact-api.php (mocked Resend via RESEND_API_BASE)
```

<!-- capdesis-modulos:inicio -->
## Módulos compartidos CAPDESIS - no reimplementar
Fuente única: `CAPDESIS/capdesis-fleet-modularization` `docs/fleet-modularization/MODULOS-COMPARTIDOS.md` (ADR 212). Si una capacidad no está aquí, no existe módulo: no inventes bloque. Este bloque lo regenera `scripts/modulos/sync_bloque_modulos.py`; no lo edites a mano.
- **Pagos** `CAPDESIS/capdesis-billing` (`v0.23.0` («v0.23.0 - adoptable»; un solo tag para los cuatro ejes)): Go `github.com/CAPDESIS/capdesis-billing` (`billing`, `billing/stripe`, `billing/iap`, `billing/pricecheck`, `billing/webhookledger`); Dart `capdesis_billing` (`flutter/`); TS `@capdesis/billing-ts` (`ts/`); PHP `capdesis/capdesis-billing` (Composer VCS, raíz). Prohibido: Cliente HTTP propio contra Stripe, verificación de webhook propia, IAP propio, cálculo de precio en cliente. G2: `api.stripe.com`/`stripe-go`/`stripe-php` fuera de `capdesis-billing` falla en `enforce`.
- **Correo** `CAPDESIS/capdesis-email` (`go/v0.2.0`; TS `ts-v0.1.3`): Go `github.com/CAPDESIS/capdesis-email/go` (`resend`, `emailx`, `svix`); TS `@capdesis/email` (`ts/`); PHP: sin eje (sin consumidor medido, D9). Prohibido: Cliente Resend propio, SMTP cliente en producción, verificador Svix propio, envío sin `Idempotency-Key`. G2: `api.resend.com`/`net/smtp`/`gomail`/`PHPMailer`/`nodemailer` fuera de `capdesis-email` falla en `enforce`.
- **Almacenamiento** `CAPDESIS/capdesis-storage` (Go `go/v0.10.0`; Dart `v0.0.9` (tag sin prefijo `dart-`, medido así)): Go `github.com/CAPDESIS/capdesis-storage/go` (`r2`); Dart `capdesis_storage` (raíz, `lib/`). Prohibido: SDK S3/MinIO crudo, presign/firma SigV4 propios, archivos de usuario en disco local del contenedor. G2: `aws-sdk-go-v2/service/s3`/`minio-go`/`@aws-sdk/client-s3`/`aws-sdk-php` fuera de `capdesis-storage` falla en `enforce`.
- **Autenticación** `CAPDESIS/capdesis-auth` (Go `go/v0.3.0`; Dart `dart-v0.0.5`; TS `ts-v0.1.1`): Go `github.com/CAPDESIS/capdesis-auth/go` (`jwt`, `lockout`, `socialauth`); Dart `capdesis_auth` (`dart/`); TS `@capdesis/auth` (`ts/`). Prohibido: Emisor/verificador JWT propio, lockout propio, social login propio, almacén de tokens Flutter propio (el de `capdesis-storage/lib` quedó deprecado). G2 no vigila auth por host de proveedor; la vigencia es `CONSUMERS.md` + revisión de PR (§7 doc 213).
- **IA** `CAPDESIS/capdesis-ai` (Go `go/v0.3.0`; TS `ts-v0.2.1`): Go `github.com/CAPDESIS/capdesis-ai/go` (`openrouter`, `costguard`); TS `@capdesis/ai` (`ts/`). Prohibido: Cliente OpenRouter propio, cadena de modelos o `costguard` propios; la política (retención ZDR, fail-fast) se inyecta, no se codifica en la app. G2: `openrouter.ai` fuera de `capdesis-ai` falla en `enforce`.
- **Red saliente** `CAPDESIS/capdesis-net` (Go `go/v0.1.0`; Dart `dart-v0.3.0`): Go `github.com/CAPDESIS/capdesis-net/go` (`httpx`); Dart `capdesis_net` (`dart/`). Prohibido: Pila HTTP saliente propia (timeouts, reintento, refresh 401 con cola, errores tipados) en Go o Dart. G2 no vigila red por host; vigencia por `CONSUMERS.md` + revisión de PR.
- **Borde de servidor** `CAPDESIS/capdesis-go-kit` (`v0.17.0`): Go `github.com/CAPDESIS/capdesis-go-kit` (`envconfig`, `clientip`, `ratelimit`, `corsx`, `secheaders`, `turnstile`, `internalonly`, `csvsafe`, `sqllike`); los paquetes de correo (`resend`/`emailx`/`svix`) se retiraron en `v0.15.0` y los de auth (`socialauth`/`lockout`) en `v0.16.0`, ambos con inventario fleet en 0. Prohibido: Reimplementar config por entorno, IP de cliente, rate limit, CORS, cabeceras de seguridad o Turnstile; importar los reenvíos deprecados en código nuevo. G2 no vigila el borde; vigencia por `CONSUMERS.md` + revisión de PR. Un solo PR abierto a la vez en este repo (doc 213 §4.0).
- **TS edge** `CAPDESIS/capdesis-kit-ts` (`v2.0.1`): TS `@capdesis/kit` (`src/clientip`, `src/ratelimit`, `src/turnstile`). Prohibido: Reimplementar IP de cliente, rate limit o Turnstile en TS; correo/auth/IA en TS van a su repo de capacidad, no aquí. G2 no vigila TS edge; vigencia por `CONSUMERS.md` + revisión de PR.
- **UI** `CAPDESIS/capdesis-ui` (Dart `flutter-v0.12.3` (sin release adoptable: solo tag, el eje Dart no publica GitHub Release); TS `v0.5.0` (ejes separados: una adoptable Dart no mueve el eje TS)): Dart `capdesis_ui` (`packages/ui-flutter`); TS `@capdesis/ui-astro` (`packages/ui-astro`), `@capdesis/ui-react` (`packages/ui-react`) y tokens (`packages/tokens-*`). Prohibido: Fork local de widgets/tokens de la flota; la UI de producto se queda en cada app, los primitivos compartidos no. G2 no vigila UI; vigencia por `CONSUMERS.md`/`CONSUMPTION.md` del repo + revisión de PR.
- **Observabilidad** `CAPDESIS/capdesis-observability` (`v0.3.2`): Dart `capdesis_observability` (raíz, `lib/`). Prohibido: Bootstrap propio de Crashlytics/errores por app cuando existe el compartido. G2 no vigila observabilidad; vigencia por `CONSUMERS.md` + revisión de PR.
Nunca pinnear `main`, SHA suelto ni `file:`/`path:` en producción: release adoptable del eje de cada lenguaje (constitución X). Un tag sin release adoptable nunca se fija como si lo fuera.
Adopción por app: ver el `CONSUMERS.md` de cada módulo, no este bloque.
<!-- capdesis-modulos:fin -->
