## Commands

- `npm run verify` proves a change without waiting for CI: types, unit tests, lint, format check, a credential-free production build, a smoke test of that build and the browser tests. It takes 20–35 seconds on a recent laptop and needs no secrets. Run `npm ci` first, and `npm run test:e2e:install` once for the browser.
- It does not cover real AI providers, shared Auth sign-in, COLMAP or Modal reconstruction, the [CPU geometry test](README.md#reliability-validation), or a Railway deployment.
- Never run a plain `npm run build` on macOS: it reads development secrets. Use `ROOMFORM_LOCAL=true npm run build`.

## Tests

- Before adding a test, identify the specific behavior, a credible mistake it should catch, and an independently justified expected result.
- Prefer small, fast, reliable tests whose failures identify the broken behavior. Use integration/E2E tests for interactions isolated tests cannot establish.
- Do not reproduce implementation logic in assertions or mocks.
- Protect contracts, not incidental internal structure.
- Distinguish temporary development scaffolding from checks worth maintaining.
- Never delete or weaken a failing test just to make the suite pass.
