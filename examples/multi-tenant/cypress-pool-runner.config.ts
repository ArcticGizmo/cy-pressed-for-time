import { defineConfig } from 'cypress-pool-runner';

/**
 * Example: run the suite across three tenants. `staging` carries most of the
 * traffic (weight 4), while two smaller tenants share the rest. Failed specs
 * retry once on a different tenant, and a JUnit report is written for CI.
 */
export default defineConfig({
  concurrency: 6,
  specs: 'cypress/e2e/**/*.cy.ts',
  retries: 1,

  pool: [
    {
      name: 'staging',
      weight: 4,
      env: {
        CYPRESS_BASE_URL: 'https://staging.example.com',
        CYPRESS_AUTH_TOKEN: process.env.STAGING_TOKEN ?? '',
      },
    },
    {
      name: 'tenant-a',
      weight: 1,
      maxConcurrency: 1, // small tenant — keep it to one worker at a time
      env: {
        CYPRESS_BASE_URL: 'https://tenant-a.example.com',
        CYPRESS_AUTH_TOKEN: process.env.TENANT_A_TOKEN ?? '',
      },
    },
    {
      name: 'tenant-b',
      weight: 1,
      env: {
        CYPRESS_BASE_URL: 'https://tenant-b.example.com',
        CYPRESS_AUTH_TOKEN: process.env.TENANT_B_TOKEN ?? '',
      },
    },
  ],

  hooks: {
    // Reset each tenant's data before its worker starts.
    beforeWorker: async (entry) => {
      // await resetTenant(entry.env.CYPRESS_BASE_URL);
      console.log(`Preparing ${entry.name} (${entry.env.CYPRESS_BASE_URL})`);
    },
  },

  report: {
    junit: 'results/junit.xml',
    json: 'results/summary.json',
  },
});
