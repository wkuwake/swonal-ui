import { describe, expect, it } from 'vitest';
import { distanceText } from '../src/client/src/utils/cableSpeed';
import { armsOf, repCsvHeader, repCsvLines, summarizeReps, type SetRep } from '../src/server/setReps';

/** A rep as the board measures it, from cm. */
const rep = (n: number, lift: number, leftCm: number, rightCm: number): SetRep => ({
  rep: n, at: n * 2.4, lift, lower: 1.2, top: 0.1, bottom: 0.1, weightLb: 5,
  leftRange: leftCm / 0.254, rightRange: rightCm / 0.254, leftPeak: leftCm / 0.15, rightPeak: rightCm / 0.15,
});

// Alternating curls on a V1 (2027-01-02): the resting hand drifts 15 to 21% as far as the one that lifts
const CURLS = [
  rep(2, 0.92, 38.8, 6), rep(3, 0.76, 5.8, 44.2), rep(4, 0.86, 43.2, 6.4), rep(5, 0.88, 7.4, 47),
  rep(6, 0.99, 44.1, 7.5), rep(7, 1.01, 6.4, 49.6), rep(8, 0.97, 46.6, 9.9),
];

describe('reps done one arm at a time', () => {
  it('counts only the arm that did each alternating rep, and compares the two', () => {
    expect(armsOf(CURLS, true)).toEqual(['left', 'right', 'left', 'right', 'left', 'right', 'left']);
    expect(summarizeReps(CURLS, false, 'KG')).toEqual({
      repsMeasured: 7, firstRepSpeedCmS: 42, lastRepSpeedCmS: 48, speedLossPct: 17,
      averageRangeCm: 44.8, shortestRangeCm: 38.8, shortestRangeRep: 2,
      leftVsRight: {
        left: { reps: 4, averageRangeCm: 43.2, averageSpeedCmS: 46, speedLossPct: 4 },
        right: { reps: 3, averageRangeCm: 46.9, averageSpeedCmS: 54, speedLossPct: 16 },
        rangeSplitPct: 8, shorterSide: 'left', speedSplitPct: 13.6, slowerSide: 'left',
      },
    });
    expect(repCsvLines('Curl', 1, null, CURLS, false, 'KG', (lb) => lb).map((l) => l.split(',')[2])).toEqual(armsOf(CURLS, true));
  });

  it('names the unit of every distance and speed: inches with pounds, cm with kilograms', () => {
    expect(summarizeReps(CURLS, false, 'LB')).toMatchObject({
      firstRepSpeedInS: 16.6, averageRangeIn: 17.6, shortestRangeIn: 15.3, leftVsRight: { left: { averageRangeIn: 17 } },
    });
    expect(repCsvHeader('LB')).toContain('weight_lb,left_in,right_in,left_avg_in_s,right_avg_in_s,left_peak_in_s,right_peak_in_s,gap_in,');
    expect(repCsvHeader('KG')).not.toMatch(/_in[,_]/);
    expect(repCsvLines('Curl', 1, null, CURLS, false, 'LB', (lb) => lb)[0]).toContain(',5,15.3,2.4,16.6,');
    expect([distanceText(123, 'LB'), distanceText(123, 'LB', 1), distanceText(123, 'KG')]).toEqual(['12 in', '12.3 in', '31 cm']);
  });

  it('leaves the other hand out of a one-side move, and keeps its side number', () => {
    const raises = [rep(1, 1, 40, 8), rep(2, 1, 44, 9), rep(3, 1, 42, 12)];
    const out = summarizeReps(raises, false, 'KG');
    expect(out).toMatchObject({ averageRangeCm: 42, shortestRangeCm: 40, arm: 'left' });
    expect(out).not.toHaveProperty('leftVsRight');
    expect(repCsvLines('Raise', 1, 2, raises, false, 'KG', (lb) => lb).map((l) => l.split(',')[2])).toEqual(['2', '2', '2']);
  });

  it('still averages both cables when both carry the lift', () => {
    // A split squat with the bar is one-side, yet both cables go together
    const squats = [rep(1, 1, 40, 42), rep(2, 1, 41, 39)];
    expect(armsOf(squats, true)).toEqual([null, null]);
    expect(summarizeReps(squats, false, 'KG')).toMatchObject({ averageRangeCm: 40.5 });
    expect(armsOf([rep(1, 1, 40, 8)], false)).toEqual([null]);
    expect(summarizeReps(squats, true, 'KG')).toHaveProperty('balance');
    expect(repCsvLines('Curl', 1, null, squats, true, 'KG', (lb) => lb)[0].split(',')[2]).toBe('');
  });
});
