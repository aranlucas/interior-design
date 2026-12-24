## Commands

- `npm run verify` proves a change without waiting for CI (20–35 seconds, no secrets). Run `npm ci` first, and `npm run test:e2e:install` once for the browser.
- It does not cover real AI providers, shared Auth sign-in, COLMAP or Modal reconstruction, the [CPU geometry test](README.md#validation), or a Railway deployment.
- Never run a plain `npm run build` on macOS: it reads development secrets. Use `ROOMFORM_LOCAL=true npm run build`.
- Keep SSR in `init-only` mode so resolved secrets stay out of build artifacts.
- Stored AI layouts use plan coordinates (+x right when facing +z). `toSceneLayout` converts once to Three.js; stored evidence must keep its original convention to avoid mirrored geometry.

## Tests

- Before adding a test, identify the specific behavior, a credible mistake it should catch, and an independently justified expected result.
- Prefer small, fast tests whose failures identify the broken behavior; use integration/E2E tests for interactions isolated tests cannot establish.
- Protect contracts, not internal structure. Do not reproduce implementation logic in assertions or mocks.
- Keep temporary development scaffolding out of maintained checks. Never delete or weaken a failing test just to make the suite pass.
