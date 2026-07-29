import pc from 'picocolors';

type Colorize = (text: string) => string;

const palette: Colorize[] = [pc.cyan, pc.magenta, pc.yellow, pc.green, pc.blue, pc.red, pc.gray];

export interface Logger {
  /** Print one prefixed line. */
  line: (msg: string) => void;
}

/**
 * Create a per-slot logger that prefixes every line with a colored label. When
 * `silent` is set the logger is a no-op — used when NDJSON events own stdout and
 * human-readable output would corrupt the stream.
 */
export function createLogger(label: string, colorIndex: number, silent = false): Logger {
  if (silent) return { line: () => {} };
  const colorize = palette[colorIndex % palette.length] ?? ((t: string) => t);
  const prefix = colorize(`[${label}]`);
  return {
    line: (msg: string) => console.log(`${prefix} ${msg}`),
  };
}
