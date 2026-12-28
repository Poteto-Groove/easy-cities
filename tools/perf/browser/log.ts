export type Entry = { name: string; start: number; ms: number };
export const log: Entry[] = [];

export function timed<R>(name: string, run: () => R): R {
  const start = performance.now();
  try {
    return run();
  } finally {
    log.push({ name, start, ms: performance.now() - start });
  }
}
