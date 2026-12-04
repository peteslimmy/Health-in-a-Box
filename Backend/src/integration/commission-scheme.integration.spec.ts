/**
 * Per-department commission and the second revenue type (HMO and NHIS scheme bills), end to end
 * against a REAL PostgreSQL database: upload, commit, calculate.
 *
 *   TEST_DATABASE_URL=postgresql://user:pass@localhost:5433/hnb_scratch?schema=public npm test
 *
 * Skipped when TEST_DATABASE_URL is unset; refuses any database whose name lacks "test" or "scratch".
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ChargeRunsService } from '../charges/charge-runs.service';
import { CommissionService } from '../charges/commission.service';
import { AuditService } from '../common/services/audit.service';
import { AuthUser } from '../common/types/auth-user';
import { loadReportingStatus } from '../dashboard/reporting-status';
import { ImportsService } from '../imports/imports.service';
import { RevenueParserService } from '../imports/revenue-parser.service';
import { allHospitalsUser, superAdminUser } from '../testing/fixtures';

const url = process.env.TEST_DATABASE_URL;
const safe = !!url && /\/[^/?]*(test|scratch)[^/?]*(\?|$)/i.test(url);
const maybe = url && safe ? describe : describe.skip;

// Uploads are parsed in a child process, which is slow to start on a busy machine.
jest.setTimeout(120_000);

maybe('per-department commission and scheme revenue against a real database', () => {
  let prisma: PrismaClient;
  let imports: ImportsService;
  let runs: ChargeRunsService;
  let commission: CommissionService;
  let owner: AuthUser;
  let approver: AuthUser;
  let hospitalId: string;
  const departments: Record<string, string> = {};
  const suffix = randomUUID().slice(0, 8);

  const upload = async (
    csv: string,
    start: string,
    end: string,
    revenueType: 'COLLECTION' | 'SCHEME',
  ) => {
    const buffer = Buffer.from(csv);
    return imports.upload(
      owner,
      { buffer, size: buffer.length, originalname: `${randomUUID()}.csv` } as never,
      {
        hospitalId,
        periodStart: start,
        periodEnd: end,
        revenueType,
        createMissing: 'true',
      },
    );
  };
  const collection = (pharm: string, lab: string, total: string) =>
    `Department,Cash,Total Amount\nPharmacy,${pharm},${pharm}\nLaboratory,${lab},${lab}\nGrand Total,${total},${total}\n`;
  const schemeBill =
    'Name,In patient Bill,Out patient Bill,Total Bill\nAlpha HMO,500.00,1500.00,2000.00\nNHIS Fund,0.00,1000.00,1000.00\nGrand Total,500.00,2500.00,3000.00\n';

  const preview = (start: string, end: string) =>
    runs.preview(owner, { hospitalId, periodStart: start, periodEnd: end });
  const chargesByName = async (start: string, end: string) => {
    const result = await preview(start, end);
    const totals: Record<string, number> = {};
    for (const line of result.lines) {
      const name = line.department.name;
      totals[name] = (totals[name] ?? 0) + Number(line.chargeAmount);
    }
    return totals;
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: url! } } });
    const org = await prisma.organization.create({
      data: { name: `C ${suffix}`, slug: `c-${suffix}` },
    });
    const mk = (n: string) =>
      prisma.user.create({
        data: {
          organizationId: org.id,
          email: `${n}-${suffix}@t.local`,
          passwordHash: 'x',
          fullName: n,
        },
      });
    const [o, a] = await Promise.all([mk('owner'), mk('approver')]);
    owner = { ...superAdminUser(o.id, ['hospitals.update']), organizationId: org.id };
    approver = { ...allHospitalsUser(a.id), organizationId: org.id };
    hospitalId = (
      await prisma.hospital.create({
        data: {
          organizationId: org.id,
          code: `C${suffix}`.toUpperCase(),
          name: 'Commission Hospital',
          status: 'ACTIVE',
        },
      })
    ).id;
    for (const [code, name] of [
      ['PHARM', 'Pharmacy'],
      ['LAB', 'Laboratory'],
    ] as const) {
      departments[code] = (await prisma.department.create({ data: { hospitalId, code, name } })).id;
    }
    await prisma.paymentChannel.create({ data: { hospitalId, code: 'CASH', name: 'Cash' } });
    const audit = new AuditService(prisma as never);
    imports = new ImportsService(
      prisma as never,
      new RevenueParserService(),
      { put: async () => 'k', get: async () => Buffer.from('') } as never,
      audit,
    );
    runs = new ChargeRunsService(prisma as never, audit);
    commission = new CommissionService(prisma as never, audit);

    for (const [csv, start, end, type] of [
      [collection('1000.00', '500.00', '1500.00'), '2026-09-01', '2026-09-30', 'COLLECTION'],
      [collection('2000.00', '100.00', '2100.00'), '2026-10-01', '2026-10-31', 'COLLECTION'],
      // A scheme bill over days the collection reports already cover.
      [schemeBill, '2026-09-01', '2026-09-30', 'SCHEME'],
    ] as const) {
      const batch = await upload(csv, start, end, type);
      expect(batch.status).toBe('READY_TO_COMMIT');
      await imports.commit(approver, batch.id);
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('keeps scheme providers and columns apart from departments and payment channels', async () => {
    const providers = await prisma.department.findMany({
      where: { hospitalId, kind: 'SCHEME' },
      orderBy: { name: 'asc' },
    });
    expect(providers.map((p) => p.name)).toEqual(['Alpha HMO', 'NHIS Fund']);
    expect(await prisma.paymentChannel.count({ where: { hospitalId, kind: 'SCHEME' } })).toBe(2);
    const state = await commission.get(owner, hospitalId);
    expect(state.departments.map((d) => d.code).sort()).toEqual(['LAB', 'PHARM']);
  });

  it('refuses a second scheme bill for days already billed', async () => {
    const again = await upload(
      schemeBill.replace(/1500\.00/g, '1600.00').replace(/2000\.00/g, '2100.00'),
      '2026-09-01',
      '2026-09-30',
      'SCHEME',
    ).then(
      (batch) => batch.status,
      (error: { response?: { code?: string } }) => error.response?.code,
    );
    expect(again).not.toBe('READY_TO_COMMIT');
  });

  it('does not count a scheme bill as the hospital having reported', async () => {
    await upload(
      schemeBill.replace(/NHIS Fund/g, 'NHIS Pool'),
      '2026-11-01',
      '2026-11-30',
      'SCHEME',
    );
    const [status] = await loadReportingStatus(prisma as never, owner, '2026-12-01', hospitalId);
    expect(status?.lastReportEnd).toBe('2026-10-31');
  });

  it('only a super admin sets the commission', async () => {
    await expect(
      commission.update(approver, hospitalId, {
        mode: 'UNIFORM',
        effectiveFrom: '2026-01-01',
        generalRate: 10,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('blocks a department without its own rate instead of using the general rate', async () => {
    const state = await commission.update(owner, hospitalId, {
      mode: 'PER_DEPARTMENT',
      effectiveFrom: '2026-01-01',
      generalRate: 10,
      departments: [{ departmentId: departments.PHARM, rate: 5 }],
    });
    expect(state.mode).toBe('PER_DEPARTMENT');
    const failure = await preview('2026-09-01', '2026-09-30').then(
      () => null,
      (error: { response: { code: string; details: Array<{ message: string }> } }) =>
        error.response,
    );
    expect(failure?.code).toBe('RULE_MISSING');
    const messages = failure?.details.map((d) => d.message).join(' | ') ?? '';
    expect(messages).toContain('LAB');
    expect(messages).toContain('charges per department');
    expect(messages).not.toContain('PHARM (');
  });

  it('charges each department at its own rate and scheme bills at the general rate', async () => {
    await commission.update(owner, hospitalId, {
      mode: 'PER_DEPARTMENT',
      effectiveFrom: '2026-01-01',
      generalRate: 10,
      departments: [{ departmentId: departments.LAB, rate: 2 }],
    });
    expect(await chargesByName('2026-09-01', '2026-09-30')).toEqual({
      Pharmacy: 50,
      Laboratory: 10,
      'Alpha HMO': 200,
      'NHIS Fund': 100,
    });
  });

  it('applies a change from its date and leaves earlier periods on the old rate', async () => {
    const state = await commission.update(owner, hospitalId, {
      mode: 'PER_DEPARTMENT',
      effectiveFrom: '2026-10-01',
      generalRate: 10,
      departments: [
        { departmentId: departments.PHARM, rate: 6 },
        { departmentId: departments.LAB, exempt: true },
      ],
    });
    const pharmacy = state.departments.find((d) => d.code === 'PHARM');
    expect(pharmacy?.current).toMatchObject({ rate: '6', effectiveFrom: '2026-10-01' });
    expect((await chargesByName('2026-09-01', '2026-09-30')).Pharmacy).toBe(50);
    const october = await chargesByName('2026-10-01', '2026-10-31');
    expect(october.Pharmacy).toBe(120);
    expect(october.Laboratory ?? 0).toBe(0);
  });

  it('will not replace a rate that a charge run has already used', async () => {
    await runs.create(owner, { hospitalId, periodStart: '2026-10-01', periodEnd: '2026-10-31' });
    await expect(
      commission.update(owner, hospitalId, {
        mode: 'PER_DEPARTMENT',
        effectiveFrom: '2026-10-01',
        generalRate: 10,
        departments: [{ departmentId: departments.PHARM, rate: 9 }],
      }),
    ).rejects.toMatchObject({ response: { code: 'RATE_ALREADY_USED' } });
  });

  it('returns to one rate for the whole hospital, keeping exemptions, and records it', async () => {
    const state = await commission.update(owner, hospitalId, {
      mode: 'UNIFORM',
      effectiveFrom: '2026-11-01',
      generalRate: 8,
    });
    expect(state.mode).toBe('UNIFORM');
    expect(state.general.current).toMatchObject({ rate: '8' });
    const byCode = Object.fromEntries(state.departments.map((d) => [d.code, d.current]));
    expect(byCode.PHARM).toBeNull();
    expect(byCode.LAB).toMatchObject({ exempt: true });
    expect((await chargesByName('2026-09-01', '2026-09-30')).Pharmacy).toBe(50);
    expect(
      await prisma.auditEvent.count({ where: { hospitalId, action: 'COMMISSION_UPDATED' } }),
    ).toBe(4);
  });
});
