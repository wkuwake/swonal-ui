import { describe, expect, it } from 'vitest';
import { lagsOf, type SetRep } from '../src/server/setReps';
import type { SetTracePath } from '../src/server/setTrace';

/** A squat from the top: down in 1 s, 0.4 s at the bottom, up in 1 s, 0.6 s at the top; 3 s a rep. */
const squat = (t: number) => {
  if (t <= 0) return 245;
  const s = t % 3;
  return s < 1 ? 245 * (1 - s) : s < 1.4 ? 0 : s < 2.4 ? 245 * (s - 1.4) : 245;
};
const pathOf = (right: (t: number) => number): SetTracePath => {
  const t = Array.from({ length: 76 }, (_, i) => i * 0.12);
  return { t, left: t.map((x) => squat(x - 0.5)), right: t.map(right) };
};
const reps: SetRep[] = [0, 1].map((i) => ({
  rep: i + 1, at: 1.9 + 3 * i, lift: 1, lower: 1, top: 0.6, bottom: 0.4, weightLb: 40,
  leftRange: 245, rightRange: 245, leftPeak: 260, rightPeak: 260,
}));

describe('how the arms kept together in a move that starts at the top', () => {
  it('takes the way down before each lift, not the next rep\'s', () => {
    // The right arm comes down 0.3 s late, in rep 2 only
    const [one, two] = lagsOf(reps, pathOf((t) => squat(t - 0.5 - (t > 3.3 && t < 4.9 ? 0.3 : 0))));
    expect(one!.gap).toBeLessThan(5);
    for (const d of [one!.start, one!.top, one!.bottom]) expect(d).toBeCloseTo(0, 1);
    expect(two!.gap).toBeGreaterThan(50);
    expect(two!.bottom! - 0.3).toBeCloseTo(0, 1);
    expect(two!.top).toBeCloseTo(0, 1);
  });

  it('sees a late way down before the first lift', () => {
    const [one, two] = lagsOf(reps, pathOf((t) => squat(t - 0.5 - (t < 1.9 ? 0.3 : 0))));
    expect(Math.abs(one!.bottom! - 0.3)).toBeLessThan(0.1);
    expect(two!.gap).toBeLessThan(5);
  });
});
