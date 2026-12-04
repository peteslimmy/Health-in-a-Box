import { Decimal } from 'decimal.js';
import {
  monthFromIndex,
  monthIndex,
  nairaText,
  nextMonths,
  projectAt,
  sharePercent,
} from './me-metrics';

describe('me-metrics', () => {
  describe('monthIndex / monthFromIndex', () => {
    it('roundtrips YYYY-MM dates', () => {
      expect(monthFromIndex(monthIndex('2026-01'))).toBe('2026-01');
      expect(monthFromIndex(monthIndex('2026-12'))).toBe('2026-12');
    });

    it('computes correct numeric indices', () => {
      expect(monthIndex('2026-01')).toBe(2026 * 12 + 0);
      expect(monthIndex('2026-03')).toBe(monthIndex('2026-01') + 2);
    });
  });

  describe('nextMonths', () => {
    it('returns consecutive months after start', () => {
      expect(nextMonths('2026-01', 3)).toEqual(['2026-02', '2026-03', '2026-04']);
      expect(nextMonths('2026-11', 3)).toEqual(['2026-12', '2027-01', '2027-02']);
    });
  });

  describe('projectAt', () => {
    it('returns null with fewer than 2 points', () => {
      expect(projectAt([], 2)).toBeNull();
      expect(projectAt([{ x: 0, y: new Decimal(100) }], 2)).toBeNull();
    });

    it('projects linearly for 2+ points', () => {
      const points = [
        { x: 0, y: new Decimal(100) },
        { x: 1, y: new Decimal(200) },
      ];
      const result = projectAt(points, 2);
      expect(result?.toString()).toBe('300');
    });

    it('clamps negative projections to zero', () => {
      const points = [
        { x: 0, y: new Decimal(100) },
        { x: 1, y: new Decimal(50) },
      ];
      const result = projectAt(points, 3);
      expect(result?.toString()).toBe('0');
    });
  });

  describe('sharePercent', () => {
    it('formats percentage to 1 decimal place', () => {
      expect(sharePercent(new Decimal(50), new Decimal(200))).toBe('25.0');
      expect(sharePercent(new Decimal(1), new Decimal(3))).toBe('33.3');
    });

    it('returns null when whole is zero or negative', () => {
      expect(sharePercent(new Decimal(50), new Decimal(0))).toBeNull();
    });
  });

  describe('nairaText', () => {
    it('formats decimal with naira symbol and comma separators', () => {
      expect(nairaText(new Decimal(1234567.89))).toBe('₦1,234,567.89');
      expect(nairaText(new Decimal(0))).toBe('₦0.00');
    });
  });
});
