import path from 'node:path';

/**
 * Computes a relative path, prepending `./` if it is inside `from`
 */
export function relative(from: string): (to: string) => string;
export function relative(from: string, to: string): string;
export function relative(from: string, to?: string): string | ((to: string) => string) {
  if (to === undefined) {
    return (nextTo: string) => relative(from, nextTo);
  }
  const result = path.relative(from, to);
  // On Windows, the result is absolute if the paths are on different drives
  const isOutside = path.isAbsolute(result) || result.split(path.sep)[0] === '..';
  return isOutside ? result : `.${path.sep}${result}`;
}
