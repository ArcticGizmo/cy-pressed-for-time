import { createRequire } from 'node:module';
import type { SpecResult, WorkerJob, WorkerResult } from './types';

// Minimal shape of the bits of the Cypress Module API result we consume.
export interface CypressSpecRun {
  spec: { relative: string };
  stats: { tests?: number; passes?: number; failures?: number; duration?: number };
  /**
   * Screenshots Cypress captured for this spec, with absolute paths it resolved itself.
   * Reporting these means consumers never have to guess where `screenshotsFolder` points.
   */
  screenshots?: { path?: string }[];
}
export interface CypressRunResult {
  status?: string;
  message?: string;
  totalTests?: number;
  totalPassed?: number;
  totalFailed?: number;
  runs?: CypressSpecRun[];
}
export interface CypressModule {
  run(options: Record<string, unknown>): Promise<CypressRunResult>;
}

/**
 * Resolve the Cypress module from the consuming project. `CPR_CYPRESS_MODULE`
 * overrides the resolved module (used by integration tests to inject a stub).
 */
export function loadCypress(): CypressModule {
  const require = createRequire(import.meta.url);
  const id = process.env.CPR_CYPRESS_MODULE ?? 'cypress';
  const mod = require(id) as CypressModule | { default: CypressModule };
  return 'default' in mod ? mod.default : mod;
}

/**
 * Cypress reports `spec.relative` with the platform separator, so on Windows it comes
 * back as `cypress\e2e\a.cy.ts`. Everywhere else in the runner a spec is the POSIX path
 * the glob produced, and those strings are used as identities — timings-file keys,
 * retry lookups, report rows, and the correlation between `spec.started` and
 * `spec.finished` events. Normalizing here, at the one boundary where Cypress paths
 * enter, keeps a spec's identity stable across platforms.
 */
function toPosix(spec: string): string {
  return spec.split('\\').join('/');
}

/** Convert a Cypress Module API result into our normalized WorkerResult. */
export function normalizeCypressResult(
  job: WorkerJob,
  results: CypressRunResult,
  meta: { baseUrl?: string; durationMs: number },
): WorkerResult {
  const base = {
    slotIndex: job.slotIndex,
    instanceName: job.instanceName,
    baseUrl: meta.baseUrl,
    durationMs: meta.durationMs,
  };

  // `status: 'failed'` means Cypress itself could not run the specs.
  if (results.status === 'failed') {
    return {
      ...base,
      status: 'error',
      message: results.message ?? 'Cypress could not run',
      totalTests: 0,
      totalPassed: 0,
      totalFailed: 0,
      failedSpecs: [...job.specs],
      specResults: [],
    };
  }

  const runs = results.runs ?? [];
  const specResults: SpecResult[] = runs.map((run) => ({
    spec: toPosix(run.spec.relative),
    ok: (run.stats.failures ?? 0) === 0,
    tests: run.stats.tests ?? 0,
    passes: run.stats.passes ?? 0,
    failures: run.stats.failures ?? 0,
    durationMs: run.stats.duration ?? 0,
    // Absolute, as Cypress resolved them — left in platform form since these are paths to
    // open, not spec identities to match against the glob.
    screenshots: (run.screenshots ?? [])
      .map((shot) => shot.path)
      .filter((path): path is string => typeof path === 'string' && path.length > 0),
  }));
  const totalFailed = results.totalFailed ?? specResults.filter((s) => !s.ok).length;

  return {
    ...base,
    status: totalFailed > 0 ? 'failed' : 'passed',
    totalTests: results.totalTests ?? specResults.length,
    totalPassed: results.totalPassed ?? specResults.filter((s) => s.ok).length,
    totalFailed,
    failedSpecs: specResults.filter((s) => !s.ok).map((s) => s.spec),
    specResults,
  };
}

/** Run one job's specs through Cypress and normalize the outcome. */
export async function runJob(job: WorkerJob): Promise<WorkerResult> {
  const baseUrl = process.env.CYPRESS_BASE_URL;
  const startedAt = Date.now();
  try {
    const cypress = loadCypress();
    // Env is already injected into this process via fork(); Cypress picks up
    // CYPRESS_-prefixed vars automatically, so we don't pass `env` explicitly.
    const results = await cypress.run({
      spec: job.specs.join(','),
      ...job.cypress,
      // Set last: the orchestrator only populates this when the user hasn't chosen
      // their own reporter, so it can't be clobbering a deliberate choice.
      ...(job.reporter ? { reporter: job.reporter } : {}),
    });
    return normalizeCypressResult(job, results, { baseUrl, durationMs: Date.now() - startedAt });
  } catch (err) {
    return {
      slotIndex: job.slotIndex,
      instanceName: job.instanceName,
      baseUrl,
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      totalTests: 0,
      totalPassed: 0,
      totalFailed: 0,
      failedSpecs: [...job.specs],
      specResults: [],
      durationMs: Date.now() - startedAt,
    };
  }
}
