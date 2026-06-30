# cypress-pool-runner

Run your Cypress suite in parallel across a **pool of environment profiles** — and
divide traffic across them however you like. Each parallel worker is bound to an entry
from the pool and runs with that entry's environment variables injected, so tests
transparently hit different tenants/instances. Sharing a single instance across many
workers is fully supported; you control the split with per-instance **weights**.

> Built for teams running Cypress **locally** or on a **single CI runner** (e.g. GitHub
> Actions) without Cypress Cloud. Cross-machine distribution is out of scope — see
> [`cypress-split`](https://github.com/bahmutov/cypress-split) for that.

## Status

🚧 Early development. See [`plan.md`](./plan.md) for the phased roadmap.

- **Phase 0 — Scaffolding & tooling** ✅
- **Phase 1 — Core runner MVP** ✅ (config, weighted allocation, env injection, parallel workers, `--dry-run`)
- **Phase 2 — Timings-based distribution** ✅ (LPT bin-packing, persisted timings, drift threshold)
- **Phase 3 — Resilience** ✅ (retry failed specs on a different instance, lifecycle hooks)
- Phase 4 — Reporting & docs
- Phase 5 — Hardening & release

## How it will work

```ts
// cypress-pool-runner.config.ts
import { defineConfig } from 'cypress-pool-runner';

export default defineConfig({
  concurrency: 6, // total parallel worker slots
  specs: 'cypress/e2e/**/*.cy.ts',
  pool: [
    {
      name: 'alpha',
      weight: 3, // gets 3x the slots of a weight-1 entry
      env: { CYPRESS_BASE_URL: 'https://alpha.example.com', CYPRESS_AUTH_TOKEN: '…' },
    },
    {
      name: 'beta',
      env: { CYPRESS_BASE_URL: 'https://beta.example.com', CYPRESS_AUTH_TOKEN: '…' },
    },
  ],
});
```

```bash
npx cypress-pool-runner run
```

## Development

```bash
npm install
npm run build      # dual ESM + CJS output via tsup
npm test           # vitest
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
```

## License

MIT
