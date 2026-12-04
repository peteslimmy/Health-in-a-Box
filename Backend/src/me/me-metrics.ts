import { Decimal } from 'decimal.js';
import { moneyString } from '../common/utils/money';

/** A YYYY-MM month as a month number, so adding months is plain arithmetic. */
export function monthIndex(month: string): number {
  return Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1);
}

export function monthFromIndex(index: number): string {
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** The `count` months that follow `month`, oldest first. */
export function nextMonths(month: string, count: number): string[] {
  const start = monthIndex(month);
  return Array.from({ length: count }, (_, offset) => monthFromIndex(start + offset + 1));
}

/**
 * Least-squares projection of a value at `targetX`. Returns null with fewer than two points, so a
 * single month of data is never dressed up as a trend, and never projects below zero.
 */
export function projectAt(
  points: Array<{ x: number; y: Decimal }>,
  targetX: number,
): Decimal | null {
  if (points.length < 2) return null;
  const n = new Decimal(points.length);
  let sumX = new Decimal(0);
  let sumY = new Decimal(0);
  let sumXY = new Decimal(0);
  let sumXX = new Decimal(0);
  for (const point of points) {
    const x = new Decimal(point.x);
    sumX = sumX.plus(x);
    sumY = sumY.plus(point.y);
    sumXY = sumXY.plus(x.times(point.y));
    sumXX = sumXX.plus(x.times(x));
  }
  const denominator = n.times(sumXX).minus(sumX.times(sumX));
  if (denominator.isZero()) return null;
  const slope = n.times(sumXY).minus(sumX.times(sumY)).div(denominator);
  const intercept = sumY.minus(slope.times(sumX)).div(n);
  const projection = slope.times(targetX).plus(intercept);
  return projection.isNegative() ? new Decimal(0) : projection;
}

/** `part` as a percentage of `whole` with one decimal, or null when there is nothing to divide by. */
export function sharePercent(part: Decimal, whole: Decimal): string | null {
  return whole.gt(0) ? part.div(whole).times(100).toDecimalPlaces(1).toFixed(1) : null;
}

/** Naira text for observation sentences; the figures themselves stay separate from the prose. */
export function nairaText(value: Decimal): string {
  const [whole, fraction] = moneyString(value).split('.');
  return `₦${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction ?? '00'}`;
}
