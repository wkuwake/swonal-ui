import { z } from 'zod';
import type { SetRep } from './setReps';

/**
 * Both cables' positions through a set, as the kiosk saved them (its `model/CableTrace.kt`): a version, then for each
 * reading what changed since the one before: time in 10 ms, left and right in tenths of the board's unit.
 */
export const MAX_TRACE_JSON = 40_000;
const TraceSchema = z.array(z.number().int().min(-2_000_000).max(2_000_000)).min(7).max(1 + 3 * 2400);

/** Seconds from the set's start, and each arm in the board's unit. */
export interface SetTracePath {
  t: number[];
  left: number[];
  right: number[];
}

export function parseSetTrace(json: string | null | undefined): SetTracePath | null {
  if (!json || json.length > MAX_TRACE_JSON) return null;
  try {
    const read = TraceSchema.safeParse(JSON.parse(json));
    if (!read.success || read.data[0] !== 1 || read.data.length % 3 !== 1) return null;
    const out: SetTracePath = { t: [], left: [], right: [] };
    let [t, l, r] = [0, 0, 0];
    for (let i = 1; i < read.data.length; i += 3) {
      if (read.data[i] < 0) return null;
      t += read.data[i];
      l += read.data[i + 1];
      r += read.data[i + 2];
      out.t.push(t / 100);
      out.left.push(l / 10);
      out.right.push(r / 10);
    }
    return out;
  } catch {
    return null;
  }
}

export const storedSetTrace = (json: string | null | undefined): string | null => (parseSetTrace(json) ? (json as string) : null);

/** How the arms kept together in one rep. Delays in seconds, + = the right arm was later; null = not seen. */
export interface RepLag {
  /** The furthest one arm was ahead of the other at the same moment, in the board's unit. */
  gap: number;
  start: number | null;
  top: number | null;
  bottom: number | null;
}

/** An arm has set off once it is this far up its own way, is at the top this far, and down again at the first. */
const LOW = 0.15;
const HIGH = 0.9;

/** When [x] passed [level] between the readings [i] - 1 and [i]. A reading stands until the next one: the move began at most one reading earlier. */
function passing(t: number[], x: number[], i: number, level: number): number {
  const began = Math.max(t[i - 1], t[i] - READING_SEC);
  return began + ((level - x[i - 1]) / (x[i] - x[i - 1])) * (t[i] - began);
}

/** One arm in one rep: how far up its own way it is at each reading, from its own lowest point before its top. */
function armPath(t: number[], x: number[]) {
  const peak = x.indexOf(Math.max(...x));
  const valley = Math.min(...x.slice(0, peak + 1));
  const range = x[peak] - valley;
  /** When it passes [part] of its way going up (or down again after the top), between two readings. */
  const crossing = (part: number, up: boolean): number | null => {
    const level = valley + part * range;
    let from = up ? 1 : peak + 1;
    if (up) for (let i = peak; i > 0; i--) if (x[i - 1] < level) { from = i; break; }
    for (let i = from; i < x.length; i++) {
      if (up ? x[i - 1] < level && x[i] >= level : x[i - 1] > level && x[i] <= level) {
        return passing(t, x, i, level);
      }
    }
    return null;
  };
  return { valley, range, top: peak, crossing };
}

/** The board reads the cables about this often. */
const READING_SEC = 0.13;

/**
 * Whether the set is of a move that starts at the top (a squat): the cables came down about as far as they then went up.
 * Each rep's `lower` is then the way down before its lift, as the kiosk decides it too (its SetTiming.kt).
 */
export function startsAtTop(path: SetTracePath, first: SetRep | undefined): boolean {
  if (first?.lower == null) return false;
  let [high, drop] = [-Infinity, 0];
  for (let i = 0; i < path.t.length && path.t[i] <= first.at + 0.3; i++) {
    const sum = path.left[i] + path.right[i];
    high = Math.max(high, sum);
    drop = Math.max(drop, high - sum);
  }
  return drop > 0 && drop >= 0.7 * (first.leftRange + first.rightRange);
}

/** [next]: when the rep after it starts, whose way up isn't this one's. [fromTop]: [startsAtTop]. Null when [rep] isn't in the trace, or only one arm lifted. */
export function repLag(path: SetTracePath, rep: SetRep, still: number, next = Infinity, fromTop = false): RepLag | null {
  if (Math.min(rep.leftRange, rep.rightRange) < still * Math.max(rep.leftRange, rep.rightRange) || rep.leftRange <= 0) return null;
  const liftFrom = rep.at - 0.3;
  const from = fromTop ? liftFrom - (rep.bottom ?? 0) - (rep.lower ?? 0) : liftFrom;
  const topUntil = rep.at + rep.lift + (rep.top ?? 0);
  const until = fromTop ? topUntil : Math.min(topUntil + (rep.lower ?? rep.lift) + 0.2, next);
  const [t, left, right]: number[][] = [[], [], []];
  for (let i = 0; i < path.t.length && path.t[i] <= until; i++) {
    // The reading that stands as the window opens counts too
    if (path.t[i] < from && (path.t[i + 1] ?? Infinity) <= from) continue;
    t.push(path.t[i]);
    left.push(path.left[i]);
    right.push(path.right[i]);
  }
  if (t.length < 4) return null;
  // The top a rep came down from isn't the one it goes up to
  const lift = fromTop ? Math.max(0, t.findIndex((_, i) => (t[i + 1] ?? Infinity) > liftFrom)) : 0;
  const l = armPath(t.slice(lift), left.slice(lift));
  const r = armPath(t.slice(lift), right.slice(lift));
  if (l.range <= 0 || r.range <= 0) return null;
  const between = (a: number | null, b: number | null) => (a == null || b == null ? null : b - a);
  const late = (part: number, up: boolean) => between(l.crossing(part, up), r.crossing(part, up));
  /** When an arm last came down to [LOW] before it went up to its top. */
  const cameDown = (x: number[], arm: typeof l): number | null => {
    const level = arm.valley + LOW * arm.range;
    const top = lift + arm.top;
    for (let i = top; i > 0; i--) if (x[i - 1] > level && x[i] <= level) return passing(t, x, i, level);
    return null;
  };
  return {
    gap: Math.max(...t.map((_, i) => Math.abs(left[i] - l.valley - (right[i] - r.valley)))),
    start: late(LOW, true),
    top: late(HIGH, true),
    bottom: fromTop ? between(cameDown(left, l), cameDown(right, r)) : late(LOW, false),
  };
}
