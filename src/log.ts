import pc from 'picocolors';

type Colorize = (text: string) => string;

const palette: Colorize[] = [pc.cyan, pc.magenta, pc.yellow, pc.green, pc.blue, pc.red, pc.gray];

export interface Logger {
  /** Print one prefixed line. */
  line: (msg: string) => void;
}

/** Create a per-slot logger that prefixes every line with a colored label. */
export function createLogger(label: string, colorIndex: number): Logger {
  const colorize = palette[colorIndex % palette.length] ?? ((t: string) => t);
  const prefix = colorize(`[${label}]`);
  return {
    line: (msg: string) => console.log(`${prefix} ${msg}`),
  };
}
