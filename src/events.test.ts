import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createEventLog,
  newRunId,
  normalizeEvents,
  resolveEventsFile,
  DEFAULT_EVENTS_DIR,
  type RunEvent,
} from './events';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cpr-events-'));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function readEvents(file: string): RunEvent[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as RunEvent);
}

describe('newRunId', () => {
  it('is filename-safe and sorts chronologically', () => {
    const early = newRunId(new Date('2026-07-29T10:00:00.000Z'));
    const late = newRunId(new Date('2026-07-29T11:00:00.000Z'));
    expect(early < late).toBe(true);
    // No characters Windows rejects in a filename.
    expect(early).not.toMatch(/[:*?"<>|\\/]/);
  });

  it('distinguishes two runs started in the same millisecond', () => {
    const now = new Date('2026-07-29T10:00:00.000Z');
    expect(newRunId(now)).not.toBe(newRunId(now));
  });
});

describe('normalizeEvents', () => {
  it('maps the boolean sugar onto its object form', () => {
    expect(normalizeEvents(undefined)).toBeUndefined();
    expect(normalizeEvents(false)).toBeUndefined();
    expect(normalizeEvents(true)).toEqual({});
    expect(normalizeEvents({ stdout: true })).toEqual({ stdout: true });
  });
});

describe('resolveEventsFile', () => {
  it('defaults to a per-run file in the default directory', () => {
    const path = resolveEventsFile({}, tmp, 'run-1');
    expect(path).toBe(join(tmp, DEFAULT_EVENTS_DIR, 'run-1.ndjson'));
  });

  it('prefers an explicit file over a directory', () => {
    const path = resolveEventsFile({ dir: 'runs', file: 'out/x.ndjson' }, tmp, 'run-1');
    expect(path).toBe(join(tmp, 'out/x.ndjson'));
  });

  it('writes no file when only stdout was asked for', () => {
    expect(resolveEventsFile({ stdout: true }, tmp, 'run-1')).toBeUndefined();
  });

  it('honours an absolute file path unchanged', () => {
    const abs = join(tmp, 'abs.ndjson');
    expect(resolveEventsFile({ file: abs }, tmp, 'run-1')).toBe(abs);
  });
});

describe('createEventLog', () => {
  it('is a no-op when events are not configured', async () => {
    const log = await createEventLog(undefined, tmp, 'run-1');
    expect(log.enabled).toBe(false);
    expect(log.file).toBeUndefined();
    log.emit({ type: 'line', worker: null, stream: 'stdout', text: 'ignored' });
    await log.close();
  });

  it('writes one NDJSON object per event with a gapless seq', async () => {
    const log = await createEventLog({ dir: 'runs' }, tmp, 'run-1');
    log.emit({ type: 'line', worker: 0, stream: 'stdout', text: 'first' });
    log.emit({ type: 'line', worker: 1, stream: 'stderr', text: 'second' });
    log.emit({ type: 'line', worker: null, stream: 'stdout', text: 'third' });
    await log.close();

    const events = readEvents(join(tmp, 'runs', 'run-1.ndjson'));
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events.every((e) => e.runId === 'run-1')).toBe(true);
    expect(events.every((e) => typeof e.t === 'number')).toBe(true);
    expect(events.map((e) => (e.type === 'line' ? e.worker : undefined))).toEqual([0, 1, null]);
  });

  it('creates the directory and reports the resolved path', async () => {
    const log = await createEventLog({ dir: 'nested/deep' }, tmp, 'run-2');
    expect(log.enabled).toBe(true);
    expect(log.file).toBe(join(tmp, 'nested/deep', 'run-2.ndjson'));
    log.emit({ type: 'run.failed', message: 'boom', durationMs: 1 });
    await log.close();
    expect(readEvents(log.file!)).toHaveLength(1);
  });

  it('escapes control characters so one event is always one line', async () => {
    const log = await createEventLog({ file: 'x.ndjson' }, tmp, 'run-3');
    log.emit({ type: 'line', worker: 0, stream: 'stdout', text: 'a\nb\tc[31mred' });
    await log.close();

    const raw = readFileSync(join(tmp, 'x.ndjson'), 'utf8');
    expect(raw.trimEnd().split('\n')).toHaveLength(1);
    const [event] = readEvents(join(tmp, 'x.ndjson'));
    // ANSI is preserved verbatim — the consumer decides how to render it.
    expect(event?.type === 'line' && event.text).toBe('a\nb\tc[31mred');
  });
});
