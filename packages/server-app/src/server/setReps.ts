import { z } from 'zod';
import type { WeightUnit } from './utils/units';
import { repLag, startsAtTop, type RepLag, type SetTracePath } from './setTrace';

/**
 * Each counted rep of a set as the cables moved, measured by the kiosk (its `model/RepMotion.kt`, RepRow). Stored as
 * sent in SetLog.repsJson, a list of rows in [COLUMNS]' order; null = not measured. Seconds, and
 * ranges and speeds in the motor board's own unit: [DISTANCE] turns them into the
 * lifter's inches or cm where they are shown, never where they are kept.
 */
const COLUMNS = ['rep', 'at', 'lift', 'lower', 'top', 'bottom', 'weightLb', 'leftRange', 'rightRange', 'leftPeak', 'rightPeak'] as const;
const OPTIONAL = new Set<string>(['lower', 'top', 'bottom']);
const MAX_JSON = 20_000;

/** The board's unit is a tenth of an inch: 66 inches pulled out read 649 (Tonal V1, 2026-12-30). */
const IN = 0.1;

/** Inches with pounds, cm with kilograms. Every field and column says which, so a reader can't take one for the other. */
const DISTANCE = {
  LB: { of: (n: number) => n * IN, field: 'In', speedField: 'InS', column: 'in', speedPlaces: 1 },
  KG: { of: (n: number) => n * IN * 2.54, field: 'Cm', speedField: 'CmS', column: 'cm', speedPlaces: 0 },
} as const;

const RowsSchema = z.array(z.array(z.number().min(0).max(100_000).nullable()).min(COLUMNS.length).max(20)).min(1).max(150);

export interface SetRep {
  rep: number;
  at: number;
  lift: number;
  lower: number | null;
  top: number | null;
  bottom: number | null;
  weightLb: number;
  leftRange: number;
  rightRange: number;
  leftPeak: number;
  rightPeak: number;
}

export function parseSetReps(json: string | null | undefined): SetRep[] | null {
  if (!json || json.length > MAX_JSON) return null;
  try {
    const rows = RowsSchema.safeParse(JSON.parse(json));
    if (!rows.success) return null;
    if (rows.data.some((r) => COLUMNS.some((name, i) => r[i] == null && !OPTIONAL.has(name)))) return null;
    return rows.data.map((r) => Object.fromEntries(COLUMNS.map((name, i) => [name, r[i]])) as unknown as SetRep);
  } catch {
    return null;
  }
}

/** The column for a set sent by a kiosk: only what reads as reps, else null. */
export function storedSetReps(json: string | null | undefined): string | null {
  return parseSetReps(json) ? (json as string) : null;
}

const round = (n: number, places = 0) => Math.round(n * 10 ** places) / 10 ** places;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** An arm that moved less than this share of the other one wasn't lifting. */
const STILL = 0.15;

/** Each rep's [RepLag], in [reps]' order; null where the set's trace doesn't show it. */
export function lagsOf(reps: readonly SetRep[], path: SetTracePath | null): Array<RepLag | null> {
  const fromTop = path != null && startsAtTop(path, reps[0]);
  return reps.map((r, i) => (path ? repLag(path, r, STILL, reps[i + 1]?.at, fromTop) : null));
}

/** In a move done one arm at a time, arms that usually go at least this evenly lift together after all (a lunge with the bar). */
const SHARED = 0.5;

export type Arm = 'left' | 'right';
const rangeOfArm = (r: SetRep, arm: Arm) => (arm === 'left' ? r.leftRange : r.rightRange);
const evenness = (r: SetRep) => {
  const most = Math.max(r.leftRange, r.rightRange);
  return most > 0 ? Math.min(r.leftRange, r.rightRange) / most : 1;
};

/**
 * The arm that did each rep, null = both. With [oneAtATime] (an alternating or one-side move) it is the one that went
 * further: the resting hand drifts a few inches while the other lifts (up to 21% as far in an alternating curl on a V1).
 */
export function armsOf(reps: readonly SetRep[], oneAtATime: boolean): Array<Arm | null> {
  const shares = reps.map(evenness).sort((a, b) => a - b);
  const apart = oneAtATime && shares[Math.floor(shares.length / 2)] < SHARED;
  return reps.map((r) => (apart || evenness(r) < STILL ? (r.leftRange >= r.rightRange ? 'left' : 'right') : null));
}

/** A rep's range: of the arm that lifted, or both averaged. */
const rangeOf = (r: SetRep, arm: Arm | null) => (arm ? rangeOfArm(r, arm) : (r.leftRange + r.rightRange) / 2);
const speedOf = (r: SetRep, arm: Arm | null) => (r.lift > 0 ? rangeOf(r, arm) / r.lift : 0);
const lossPct = (speeds: number[]) => {
  const fastest = Math.max(...speeds);
  return fastest > 0 ? round((1 - speeds[speeds.length - 1] / fastest) * 100) : 0;
};

/** Which side falls short, from how much (in %, + = the right one). */
const behind = (pct: number) => (Math.abs(pct) < 0.5 ? 'even' : pct > 0 ? 'right' : 'left');

/**
 * What a coach reads first: how speed and range went over the set, and with [bothArms] (a lift on the bar, or both arms
 * together) how even they were. No balance when only one cable was used. A move done one arm at a time tells which
 * arm it was, or compares the two over their own reps.
 */
export function summarizeReps(reps: readonly SetRep[], bothArms: boolean, unit: WeightUnit, lags: ReadonlyArray<RepLag | null> = []): Record<string, unknown> {
  const d = DISTANCE[unit];
  const arms = armsOf(reps, !bothArms);
  const speeds = reps.map((r, i) => d.of(speedOf(r, arms[i])));
  const ranges = reps.map((r, i) => d.of(rangeOf(r, arms[i])));
  const out: Record<string, unknown> = {
    repsMeasured: reps.length,
    [`firstRepSpeed${d.speedField}`]: round(speeds[0], d.speedPlaces),
    [`lastRepSpeed${d.speedField}`]: round(speeds[speeds.length - 1], d.speedPlaces),
    speedLossPct: lossPct(speeds),
    [`averageRange${d.field}`]: round(mean(ranges), 1),
    [`shortestRange${d.field}`]: round(Math.min(...ranges), 1),
    shortestRangeRep: reps[ranges.indexOf(Math.min(...ranges))].rep,
  };
  if (!bothArms) {
    const of = (arm: Arm) => {
      const mine = reps.flatMap((_, i) => (arms[i] === arm ? [i] : []));
      return { reps: mine.length, range: mean(mine.map((i) => ranges[i])), speed: mean(mine.map((i) => speeds[i])), loss: lossPct(mine.map((i) => speeds[i])) };
    };
    const [l, r] = [of('left'), of('right')];
    if (l.reps && r.reps) {
      const shown = (a: typeof l) => ({
        reps: a.reps,
        [`averageRange${d.field}`]: round(a.range, 1),
        [`averageSpeed${d.speedField}`]: round(a.speed, d.speedPlaces),
        speedLossPct: a.loss,
      });
      // + = the right arm is behind
      const split = (a: number, b: number) => (Math.max(a, b) > 0 ? ((a - b) / Math.max(a, b)) * 100 : 0);
      const [range, speed] = [split(l.range, r.range), split(l.speed, r.speed)];
      out.leftVsRight = {
        left: shown(l),
        right: shown(r),
        rangeSplitPct: round(Math.abs(range), 1),
        shorterSide: behind(range),
        speedSplitPct: round(Math.abs(speed), 1),
        slowerSide: behind(speed),
      };
    } else if (l.reps === reps.length || r.reps === reps.length) out.arm = l.reps ? 'left' : 'right';
  }
  const left = Math.max(...reps.map((r) => r.leftRange));
  const right = Math.max(...reps.map((r) => r.rightRange));
  if (bothArms && Math.min(left, right) >= STILL * Math.max(left, right) && Math.max(left, right) > 0) {
    // How much shorter the shorter side was; + = the right one
    const splits = reps.map((r) => {
      const most = Math.max(r.leftRange, r.rightRange);
      return most > 0 ? ((r.leftRange - r.rightRange) / most) * 100 : 0;
    });
    const sizes = splits.map(Math.abs);
    const worst = sizes.indexOf(Math.max(...sizes));
    out.balance = {
      averageSplitPct: round(mean(sizes), 1),
      worstSplitPct: round(sizes[worst], 1),
      worstRep: reps[worst].rep,
      shorterSide: behind(mean(splits)),
    };
    const seen = lags.flatMap((lag, i) => (lag ? [{ rep: reps[i].rep, ...lag }] : []));
    if (seen.length) {
      const apart = seen.reduce((a, b) => (b.gap > a.gap ? b : a));
      const delays = seen.flatMap((s) => [s.start, s.top, s.bottom].filter((d): d is number => d != null).map((d) => ({ rep: s.rep, d })));
      const latest = delays.length ? delays.reduce((a, b) => (Math.abs(b.d) > Math.abs(a.d) ? b : a)) : null;
      const average = delays.length ? mean(delays.map((x) => x.d)) : 0;
      out.lag = {
        [`averageGap${d.field}`]: round(d.of(mean(seen.map((s) => s.gap))), 1),
        [`worstGap${d.field}`]: round(d.of(apart.gap), 1),
        worstGapRep: apart.rep,
        ...(latest
          ? {
              averageDelaySec: round(mean(delays.map((x) => Math.abs(x.d))), 2),
              worstDelaySec: round(Math.abs(latest.d), 2),
              worstDelayRep: latest.rep,
              laterSide: Math.abs(average) < 0.05 ? 'even' : average > 0 ? 'right' : 'left',
            }
          : {}),
      };
    }
  }
  return out;
}

export function repCsvHeader(unit: WeightUnit): string {
  const c = DISTANCE[unit].column;
  return `exercise,set,side,rep,start_s,lift_s,lower_s,top_hold_s,bottom_hold_s,weight_${unit.toLowerCase()},left_${c},right_${c},left_avg_${c}_s,right_avg_${c}_s,left_peak_${c}_s,right_peak_${c}_s,gap_${c},start_delay_s,top_delay_s,bottom_delay_s`;
}

const csvText = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * One line per rep. Its side: [side] is 1 or 2 for a one-side move, whose sides share a set number; without it, a move
 * done one arm at a time (not [bothArms]) names the arm that did the rep. [weight] gives it in the reader's [unit].
 */
export function repCsvLines(exercise: string, set: number, side: number | null, reps: readonly SetRep[], bothArms: boolean, unit: WeightUnit, weight: (lb: number) => number, lags: ReadonlyArray<RepLag | null> = []): string[] {
  const d = DISTANCE[unit];
  const arms = armsOf(reps, !bothArms);
  return reps.map((r, i) => {
    const speed = (range: number) => (r.lift > 0 ? round(d.of(range) / r.lift, d.speedPlaces) : 0);
    const lag = lags[i];
    const delay = (s: number | null | undefined) => (s == null ? '' : round(s, 2));
    return [
      csvText(exercise), set, side ?? (bothArms ? '' : (arms[i] ?? '')), r.rep, r.at, r.lift, r.lower ?? '', r.top ?? '', r.bottom ?? '', weight(r.weightLb),
      round(d.of(r.leftRange), 1), round(d.of(r.rightRange), 1), speed(r.leftRange), speed(r.rightRange), round(d.of(r.leftPeak), d.speedPlaces), round(d.of(r.rightPeak), d.speedPlaces),
      lag ? round(d.of(lag.gap), 1) : '', delay(lag?.start), delay(lag?.top), delay(lag?.bottom),
    ].join(',');
  });
}
