/**
 * Emailed codes come from a secure generator and keep their leading zeros
 * (LOOP-254). See lib/generateCode.ts for what goes wrong otherwise.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateCode } from '../src/lib/generateCode';

/** Make crypto.getRandomValues hand out exactly these 32-bit values, in order. */
function stubRandom(...values: number[]) {
  return vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    const next = values.shift();
    if (next === undefined) throw new Error('drew more random values than expected');
    (array as unknown as Uint32Array)[0] = next;
    return array;
  });
}

afterEach(() => vi.restoreAllMocks());

describe('generateCode', () => {
  it.each([4, 6])('always returns exactly %i digits', (digits) => {
    const shape = new RegExp(`^\\d{${digits}}$`);
    for (let i = 0; i < 2000; i++) expect(generateCode(digits)).toMatch(shape);
  });

  it('keeps leading zeros', () => {
    stubRandom(42317, 0, 7);
    expect(generateCode(6)).toBe('042317');
    expect(generateCode(6)).toBe('000000');
    expect(generateCode(4)).toBe('0007');
  });

  it('redraws values that would make low codes likelier', () => {
    // 4294 * 10^6 is the last whole multiple of 10^6 below 2^32.
    const spy = stubRandom(4_294_000_000, 2 ** 32 - 1, 4_293_999_999);
    expect(generateCode(6)).toBe('999999');
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('never uses Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    generateCode(6);
    expect(spy).not.toHaveBeenCalled();
  });
});

// The bug was three copies of one unsafe line. A fourth route written the old
// way would pass every other test, so look for it in the source.
it('no route calls Math.random', () => {
  const dir = join(__dirname, '..', 'src', 'routes');
  const offenders = readdirSync(dir).filter((f) =>
    readFileSync(join(dir, f), 'utf-8').includes('Math.random('),
  );
  expect(offenders).toEqual([]);
});
