import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { loadReportingStatus } from '../dashboard/reporting-status';
import { lastMonths } from '../dashboard/trend-series';
import { AuthUser } from '../common/types/auth-user';
import { dateInTimeZone, parseDate } from '../common/utils/dates';
import { moneyString } from '../common/utils/money';
import { assertHospitalAccess, hospitalWhere } from '../common/utils/scope';
import { PrismaService } from '../prisma/prisma.service';
import { nairaText, nextMonths, projectAt, sharePercent } from './me-metrics';

const TIME_ZONE = 'Africa/Lagos';
const FORECAST_MONTHS = 3;
const MIN_MONTHS = 3;
const MAX_MONTHS = 24;
const FORECAST_BASIS =
  'Least-squares trend of the monthly figures in the window; a projection, not a commitment.';

const dec = (value: Prisma.Decimal | string | number | null | undefined) =>
  new Decimal(value === null || value === undefined || value === '' ? 0 : value.toString());

export type MeQuery = { hospitalId?: string; months?: number };

type Observation = {
  area: 'Reporting' | 'Revenue' | 'Service charge' | 'Collections' | 'Receivables';
  severity: 'info' | 'attention' | 'urgent';
  title: string;
  detail: string;
};

type MonthCell = {
  month: string;
  reportedRevenue: Decimal;
  expectedCharge: Decimal;
  receipts: Decimal;
};

type Accumulator = {
  reportedRevenue: Decimal;
  chargeBase: Decimal;
  expectedCharge: Decimal;
  receipts: Decimal;
  outstanding: Decimal;
  overdue: Decimal;
  unallocated: Decimal;
  reportsCount: number;
  reportedMonths: Set<string>;
  months: Map<string, MonthCell>;
};

type ChannelAmount = { code: string; name: string; amount: Decimal };

export type MeOverview = {
  currency: string;
  asAt: string;
  months: number;
  period: { from: string; to: string };
  totals: {
    reportedRevenue: string;
    chargeBase: string;
    expectedCharge: string;
    receipts: string;
    outstanding: string;
    overdue: string;
    unallocated: string;
    yieldPct: string | null;
    settlementPct: string | null;
    overdueSharePct: string | null;
    reportsCount: number;
    hospitalsReporting: number;
    hospitalsInScope: number;
  };
  hospitals: Array<{
    hospitalId: string;
    code: string;
    name: string;
    reportedRevenue: string;
    chargeBase: string;
    expectedCharge: string;
    receipts: string;
    outstanding: string;
    overdue: string;
    unallocated: string;
    yieldPct: string | null;
    settlementPct: string | null;
    overdueSharePct: string | null;
    reportsCount: number;
    monthsReported: number;
    lastReportEnd: string | null;
    daysSinceReport: number | null;
    late: boolean;
    topChannel: { code: string; name: string; amount: string; sharePct: string | null } | null;
    channels: Array<{ code: string; name: string; amount: string; sharePct: string | null }>;
    monthly: Array<{
      month: string;
      reportedRevenue: string;
      expectedCharge: string;
      receipts: string;
    }>;
    forecast: {
      basis: string;
      months: string[];
      reportedRevenue: Array<string | null>;
      expectedCharge: Array<string | null>;
      receipts: Array<string | null>;
    };
    observations: Observation[];
  }>;
  channelTotals: Array<{ code: string; name: string; amount: string; sharePct: string | null }>;
};

@Injectable()
export class MeService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * FR-RPT-007 / doc 16 §3: reported revenue, expected service charge, receipts and open balances
   * are separate measures and stay side by side; nothing here is netted into a single "performance"
   * figure. Reporting dates follow Africa/Lagos.
   */
  async overview(user: AuthUser, query: MeQuery): Promise<MeOverview> {
    if (query.hospitalId) assertHospitalAccess(user, query.hospitalId);
    const count = Math.min(MAX_MONTHS, Math.max(MIN_MONTHS, query.months ?? 12));
    const today = dateInTimeZone(new Date(), TIME_ZONE);
    const months = lastMonths(today, count);
    const from = `${months[0]}-01`;
    const toDate = parseDate(today, 'to');
    const org = user.organizationId;
    const scope = hospitalWhere(user, query.hospitalId);

    const rawScope = query.hospitalId
      ? Prisma.sql`AND "hospitalId" = ${query.hospitalId}::uuid`
      : user.allHospitals
        ? Prisma.empty
        : Prisma.sql`AND "hospitalId" = ANY(${user.hospitalIds}::uuid[])`;
    const channelScope = query.hospitalId
      ? Prisma.sql`AND r."hospitalId" = ${query.hospitalId}::uuid`
      : user.allHospitals
        ? Prisma.empty
        : Prisma.sql`AND r."hospitalId" = ANY(${user.hospitalIds}::uuid[])`;

    type ReportRow = {
      hospitalId: string;
      m: string;
      total: Prisma.Decimal | string | null;
      count: number;
    };
    type RunRow = {
      hospitalId: string;
      m: string;
      base: Prisma.Decimal | string | null;
      charge: Prisma.Decimal | string | null;
    };
    type ReceiptRow = {
      hospitalId: string;
      m: string;
      total: Prisma.Decimal | string | null;
    };
    type ChannelRow = {
      hospitalId: string;
      code: string;
      amount: Prisma.Decimal | string | null;
    };

    const hospitals = await this.prisma.hospital.findMany({
      where: {
        organizationId: org,
        status: 'ACTIVE',
        ...(query.hospitalId
          ? { id: query.hospitalId }
          : user.allHospitals
            ? {}
            : { id: { in: user.hospitalIds } }),
      },
      select: { id: true, code: true, name: true, currency: true },
      orderBy: { code: 'asc' },
    });

    const [
      [reportRows, runRows, receiptRows, channelRows],
      outstanding,
      overdue,
      unallocated,
      channels,
      statuses,
    ] = await Promise.all([
      this.prisma.$transaction([
        this.prisma.$queryRaw<ReportRow[]>`
            SELECT "hospitalId", to_char("periodEnd", 'YYYY-MM') AS m,
                   SUM("grandTotal") AS total, COUNT(*)::int AS count
            FROM "RevenueReport"
            WHERE "organizationId" = ${org}::uuid ${rawScope} AND status = 'COMMITTED'
              AND "periodEnd" >= ${from}::date AND "periodEnd" <= ${today}::date
            GROUP BY 1, 2`,
        this.prisma.$queryRaw<RunRow[]>`
            SELECT "hospitalId", to_char("periodEnd", 'YYYY-MM') AS m,
                   SUM("baseTotal") AS base, SUM("chargeTotal") AS charge
            FROM "ChargeRun"
            WHERE "organizationId" = ${org}::uuid ${rawScope} AND status = 'POSTED'
              AND "periodEnd" >= ${from}::date AND "periodEnd" <= ${today}::date
            GROUP BY 1, 2`,
        this.prisma.$queryRaw<ReceiptRow[]>`
            SELECT "hospitalId", to_char("receiptDate", 'YYYY-MM') AS m, SUM("amount") AS total
            FROM "Payment"
            WHERE "organizationId" = ${org}::uuid ${rawScope} AND status = 'POSTED'
              AND "receiptDate" >= ${from}::date AND "receiptDate" <= ${today}::date
            GROUP BY 1, 2`,
        this.prisma.$queryRaw<ChannelRow[]>`
            SELECT r."hospitalId" AS "hospitalId", e.key AS code,
                   COALESCE(SUM(
                     CASE WHEN pg_input_is_valid(e.value, 'numeric') THEN e.value::numeric ELSE 0 END
                   ), 0) AS amount
            FROM "RevenueLine" l
            JOIN "RevenueReport" r ON r.id = l."reportId"
            CROSS JOIN LATERAL jsonb_each_text(l."amountsJson") AS e(key, value)
            WHERE r."organizationId" = ${org}::uuid ${channelScope} AND r.status = 'COMMITTED'
              AND r."periodEnd" >= ${from}::date AND r."periodEnd" <= ${today}::date
            GROUP BY 1, 2`,
      ]),
      this.prisma.receivable.groupBy({
        by: ['hospitalId'],
        where: { organizationId: org, ...scope, balance: { gt: 0 } },
        _sum: { balance: true },
      }),
      this.prisma.receivable.groupBy({
        by: ['hospitalId'],
        where: { organizationId: org, ...scope, balance: { gt: 0 }, dueDate: { lt: toDate } },
        _sum: { balance: true },
      }),
      this.prisma.payment.groupBy({
        by: ['hospitalId'],
        where: {
          organizationId: org,
          ...scope,
          status: 'POSTED',
          unallocatedAmount: { gt: 0 },
        },
        _sum: { unallocatedAmount: true },
      }),
      this.prisma.paymentChannel.findMany({
        where: { hospitalId: { in: hospitals.map((hospital) => hospital.id) } },
        select: { hospitalId: true, code: true, name: true },
      }),
      loadReportingStatus(this.prisma, user, today, query.hospitalId),
    ]);

    const cells = new Map<string, Accumulator>(
      hospitals.map((hospital) => [
        hospital.id,
        {
          reportedRevenue: new Decimal(0),
          chargeBase: new Decimal(0),
          expectedCharge: new Decimal(0),
          receipts: new Decimal(0),
          outstanding: new Decimal(0),
          overdue: new Decimal(0),
          unallocated: new Decimal(0),
          reportsCount: 0,
          reportedMonths: new Set<string>(),
          months: new Map(
            months.map((month) => [
              month,
              {
                month,
                reportedRevenue: new Decimal(0),
                expectedCharge: new Decimal(0),
                receipts: new Decimal(0),
              },
            ]),
          ),
        },
      ]),
    );

    for (const row of reportRows) {
      const cell = cells.get(row.hospitalId);
      if (!cell) continue;
      const total = dec(row.total);
      cell.reportedRevenue = cell.reportedRevenue.plus(total);
      cell.reportsCount += Number(row.count ?? 0);
      cell.reportedMonths.add(row.m);
      const month = cell.months.get(row.m);
      if (month) month.reportedRevenue = month.reportedRevenue.plus(total);
    }
    for (const row of runRows) {
      const cell = cells.get(row.hospitalId);
      if (!cell) continue;
      const charge = dec(row.charge);
      cell.chargeBase = cell.chargeBase.plus(dec(row.base));
      cell.expectedCharge = cell.expectedCharge.plus(charge);
      const month = cell.months.get(row.m);
      if (month) month.expectedCharge = month.expectedCharge.plus(charge);
    }
    for (const row of receiptRows) {
      const cell = cells.get(row.hospitalId);
      if (!cell) continue;
      const total = dec(row.total);
      cell.receipts = cell.receipts.plus(total);
      const month = cell.months.get(row.m);
      if (month) month.receipts = month.receipts.plus(total);
    }
    for (const row of outstanding) {
      const cell = cells.get(row.hospitalId);
      if (cell) cell.outstanding = dec(row._sum.balance);
    }
    for (const row of overdue) {
      const cell = cells.get(row.hospitalId);
      if (cell) cell.overdue = dec(row._sum.balance);
    }
    for (const row of unallocated) {
      const cell = cells.get(row.hospitalId);
      if (cell) cell.unallocated = dec(row._sum.unallocatedAmount);
    }

    const channelName = new Map(
      channels.map((channel) => [`${channel.hospitalId}|${channel.code}`, channel.name]),
    );
    const channelsByHospital = new Map<string, Map<string, Decimal>>();
    for (const row of channelRows) {
      let byCode = channelsByHospital.get(row.hospitalId);
      if (!byCode) {
        byCode = new Map<string, Decimal>();
        channelsByHospital.set(row.hospitalId, byCode);
      }
      byCode.set(row.code, (byCode.get(row.code) ?? new Decimal(0)).plus(dec(row.amount)));
    }

    const statusByHospital = new Map(statuses.map((status) => [status.hospitalId, status]));
    const forecastMonths = nextMonths(months[months.length - 1], FORECAST_MONTHS);

    const hospitalViews = hospitals.map((hospital) => {
      const cell = cells.get(hospital.id) as Accumulator;
      const status = statusByHospital.get(hospital.id);
      const byCode = channelsByHospital.get(hospital.id) ?? new Map<string, Decimal>();
      const channelTotal = [...byCode.values()].reduce(
        (sum, amount) => sum.plus(amount),
        new Decimal(0),
      );
      const channelViews = [...byCode.entries()]
        .map(([code, amount]) => ({
          code,
          name: channelName.get(`${hospital.id}|${code}`) ?? code,
          amount,
        }))
        .sort((a, b) => b.amount.comparedTo(a.amount))
        .map((channel) => ({
          code: channel.code,
          name: channel.name,
          amount: moneyString(channel.amount),
          sharePct: sharePercent(channel.amount, channelTotal),
        }));

      const yieldPct = sharePercent(cell.expectedCharge, cell.chargeBase);
      const settlementPct = sharePercent(cell.receipts, cell.expectedCharge);
      const overdueSharePct = sharePercent(cell.overdue, cell.outstanding);

      const monthly = months.map((month) => {
        const point = cell.months.get(month) as MonthCell;
        return {
          month,
          reportedRevenue: moneyString(point.reportedRevenue),
          expectedCharge: moneyString(point.expectedCharge),
          receipts: moneyString(point.receipts),
        };
      });

      const project = (pick: (point: MonthCell) => Decimal): Array<string | null> => {
        const points = months
          .map((month, index) => ({ x: index, y: pick(cell.months.get(month) as MonthCell) }))
          .filter((point) => point.y.gt(0));
        return forecastMonths.map((_, offset) => {
          const value = projectAt(points, months.length + offset);
          return value ? moneyString(value) : null;
        });
      };

      const observations = this.observations(hospital.name, cell, status, {
        from,
        today,
        months: count,
        channels: channelViews,
        yieldPct,
        settlementPct,
        overdueSharePct,
      });

      return {
        hospitalId: hospital.id,
        code: hospital.code,
        name: hospital.name,
        reportedRevenue: moneyString(cell.reportedRevenue),
        chargeBase: moneyString(cell.chargeBase),
        expectedCharge: moneyString(cell.expectedCharge),
        receipts: moneyString(cell.receipts),
        outstanding: moneyString(cell.outstanding),
        overdue: moneyString(cell.overdue),
        unallocated: moneyString(cell.unallocated),
        yieldPct,
        settlementPct,
        overdueSharePct,
        reportsCount: cell.reportsCount,
        monthsReported: cell.reportedMonths.size,
        lastReportEnd: status?.lastReportEnd ?? null,
        daysSinceReport: status?.daysSince ?? null,
        late: status?.late ?? true,
        topChannel: channelViews[0] ?? null,
        channels: channelViews,
        monthly,
        forecast: {
          basis: FORECAST_BASIS,
          months: forecastMonths,
          reportedRevenue: project((point) => point.reportedRevenue),
          expectedCharge: project((point) => point.expectedCharge),
          receipts: project((point) => point.receipts),
        },
        observations,
      };
    });

    const totalOf = (pick: (cell: Accumulator) => Decimal) =>
      hospitals.reduce(
        (sum, hospital) => sum.plus(pick(cells.get(hospital.id) as Accumulator)),
        new Decimal(0),
      );

    const reportedRevenue = totalOf((cell) => cell.reportedRevenue);
    const chargeBase = totalOf((cell) => cell.chargeBase);
    const expectedCharge = totalOf((cell) => cell.expectedCharge);
    const receipts = totalOf((cell) => cell.receipts);
    const outstandingTotal = totalOf((cell) => cell.outstanding);
    const overdueTotal = totalOf((cell) => cell.overdue);

    const orgChannels = new Map<string, ChannelAmount>();
    for (const [hospitalId, byCode] of channelsByHospital) {
      for (const [code, amount] of byCode) {
        const existing = orgChannels.get(code);
        if (existing) existing.amount = existing.amount.plus(amount);
        else
          orgChannels.set(code, {
            code,
            name: channelName.get(`${hospitalId}|${code}`) ?? code,
            amount,
          });
      }
    }
    const orgChannelTotal = [...orgChannels.values()].reduce(
      (sum, channel) => sum.plus(channel.amount),
      new Decimal(0),
    );
    const channelTotals = [...orgChannels.values()]
      .sort((a, b) => b.amount.comparedTo(a.amount))
      .map((channel) => ({
        code: channel.code,
        name: channel.name,
        amount: moneyString(channel.amount),
        sharePct: sharePercent(channel.amount, orgChannelTotal),
      }));

    return {
      currency: hospitals[0]?.currency ?? 'NGN',
      asAt: today,
      months: count,
      period: { from, to: today },
      totals: {
        reportedRevenue: moneyString(reportedRevenue),
        chargeBase: moneyString(chargeBase),
        expectedCharge: moneyString(expectedCharge),
        receipts: moneyString(receipts),
        outstanding: moneyString(outstandingTotal),
        overdue: moneyString(overdueTotal),
        unallocated: moneyString(totalOf((cell) => cell.unallocated)),
        yieldPct: sharePercent(expectedCharge, chargeBase),
        settlementPct: sharePercent(receipts, expectedCharge),
        overdueSharePct: sharePercent(overdueTotal, outstandingTotal),
        reportsCount: hospitals.reduce(
          (sum, hospital) => sum + (cells.get(hospital.id) as Accumulator).reportsCount,
          0,
        ),
        hospitalsReporting: hospitals.filter(
          (hospital) => (cells.get(hospital.id) as Accumulator).reportsCount > 0,
        ).length,
        hospitalsInScope: hospitals.length,
      },
      hospitals: hospitalViews,
      channelTotals,
    };
  }

  /** The findings a manager can act on, ordered reporting → revenue → charge → cash → balance. */
  private observations(
    name: string,
    cell: Accumulator,
    status: { lastReportEnd: string | null; daysSince: number | null; late: boolean } | undefined,
    context: {
      from: string;
      today: string;
      months: number;
      channels: Array<{ name: string; sharePct: string | null }>;
      yieldPct: string | null;
      settlementPct: string | null;
      overdueSharePct: string | null;
    },
  ): Observation[] {
    const observations: Observation[] = [];
    const latest = status?.lastReportEnd ? `; the latest ends ${status.lastReportEnd}` : '';

    if (cell.reportsCount === 0) {
      observations.push({
        area: 'Reporting',
        severity: 'attention',
        title: 'No committed report in this period',
        detail: `No committed revenue report for ${name} ends between ${context.from} and ${context.today}${latest}.`,
      });
    } else {
      observations.push({
        area: 'Reporting',
        severity: status?.late ? 'attention' : 'info',
        title: `${cell.reportsCount} report${cell.reportsCount === 1 ? '' : 's'} committed`,
        detail: `Reports cover ${cell.reportedMonths.size} of the ${context.months} months in the window${latest}.`,
      });
    }

    if (cell.reportedRevenue.gt(0)) {
      const top = context.channels[0];
      observations.push({
        area: 'Revenue',
        severity: 'info',
        title: `Reported revenue ${nairaText(cell.reportedRevenue)}`,
        detail: top
          ? `${top.sharePct ?? '0.0'}% of channel-evidenced revenue came through ${top.name}.`
          : 'These reports carry no channel breakdown.',
      });
    }

    if (cell.chargeBase.gt(0)) {
      const missing = cell.expectedCharge.isZero();
      observations.push({
        area: 'Service charge',
        severity: missing ? 'attention' : 'info',
        title: missing
          ? 'No service charge raised'
          : `Service charge ${nairaText(cell.expectedCharge)}`,
        detail: missing
          ? `Channel-evidenced revenue of ${nairaText(cell.chargeBase)} produced no posted charge run.`
          : `Calculated on channel-evidenced revenue of ${nairaText(cell.chargeBase)}, an effective yield of ${context.yieldPct ?? '—'}%.`,
      });
    }

    if (cell.expectedCharge.gt(0)) {
      const nothing = cell.receipts.isZero();
      observations.push({
        area: 'Collections',
        severity: nothing ? 'attention' : 'info',
        title: nothing ? 'No receipts recorded' : `Receipts ${nairaText(cell.receipts)}`,
        detail: nothing
          ? `Nothing has been received against ${nairaText(cell.expectedCharge)} of charges as at ${context.today}.`
          : `${context.settlementPct ?? '—'}% of the charges raised in the period had been received as at ${context.today}.`,
      });
    }

    if (cell.outstanding.gt(0)) {
      const share = Number(context.overdueSharePct ?? 0);
      observations.push({
        area: 'Receivables',
        severity: share >= 80 ? 'urgent' : share >= 50 ? 'attention' : 'info',
        title: `${nairaText(cell.overdue)} past due`,
        detail: `${context.overdueSharePct ?? '0.0'}% of the ${nairaText(cell.outstanding)} open balance is past its due date; ${nairaText(cell.unallocated)} of received cash is unallocated.`,
      });
    }

    return observations;
  }
}
