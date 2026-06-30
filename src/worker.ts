import { runJob } from './worker-core';
import type { WorkerJob } from './types';

// Fork entry point: receive a job over IPC, run it, report the result, exit.
process.on('message', (raw: unknown) => {
  void runJob(raw as WorkerJob).then((result) => {
    if (process.send) {
      process.send(result, () => process.exit(0));
    } else {
      process.exit(0);
    }
  });
});
