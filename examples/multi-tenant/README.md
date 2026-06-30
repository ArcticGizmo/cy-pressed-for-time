# Example: multi-tenant pool

Illustrates a realistic `cypress-pool-runner` setup:

- **Weighted traffic** — `staging` (weight 4) takes most of the 6 worker slots; two
  smaller tenants share the rest.
- **A capped instance** — `tenant-a` is limited to one concurrent worker via
  `maxConcurrency`.
- **Secrets from the environment** — auth tokens are read from `process.env` rather than
  hard-coded.
- **Retry on a different tenant** — `retries: 1`.
- **Per-worker reset** — `hooks.beforeWorker` is where you'd reset/seed a tenant.
- **CI reports** — JSON + JUnit written under `results/`.

Run it (from a project that has this config, its specs, and Cypress installed):

```bash
STAGING_TOKEN=… TENANT_A_TOKEN=… TENANT_B_TOKEN=… \
  npx cypress-pool-runner run
```

Add `--dry-run` to preview how slots and specs are allocated without launching Cypress.
