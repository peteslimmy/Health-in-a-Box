import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { MeService } from './me.service';

describe('MeService', () => {
  let service: MeService;
  let prisma: {
    hospital: { findMany: jest.Mock };
    $transaction: jest.Mock;
    $queryRaw: jest.Mock;
    receivable: { groupBy: jest.Mock };
    payment: { groupBy: jest.Mock; findMany: jest.Mock };
    paymentChannel: { findMany: jest.Mock };
    revenueReport: { groupBy: jest.Mock };
    importBatch: { groupBy: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      hospital: { findMany: jest.fn() },
      $transaction: jest.fn(),
      $queryRaw: jest.fn(),
      receivable: { groupBy: jest.fn() },
      payment: { groupBy: jest.fn(), findMany: jest.fn() },
      paymentChannel: { findMany: jest.fn() },
      revenueReport: { groupBy: jest.fn() },
      importBatch: { groupBy: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [MeService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<MeService>(MeService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('queries overview metrics for an organization', async () => {
    const user = {
      id: 'usr-1',
      organizationId: 'org-1',
      role: 'ADMIN',
      allHospitals: true,
      hospitalIds: [],
    } as any;

    prisma.hospital.findMany.mockResolvedValue([
      { id: 'hosp-1', code: 'H01', name: 'General Hospital', currency: 'NGN' },
    ]);
    prisma.$transaction.mockResolvedValue([
      [{ hospitalId: 'hosp-1', m: '2026-01', total: '100000', count: 1 }],
      [{ hospitalId: 'hosp-1', m: '2026-01', base: '100000', charge: '5000' }],
      [{ hospitalId: 'hosp-1', m: '2026-01', total: '5000' }],
      [{ hospitalId: 'hosp-1', code: 'BANK', amount: '100000' }],
    ]);
    prisma.receivable.groupBy
      .mockResolvedValueOnce([{ hospitalId: 'hosp-1', _sum: { balance: '2000' } }])
      .mockResolvedValueOnce([{ hospitalId: 'hosp-1', _sum: { balance: '1000' } }]);
    prisma.payment.groupBy.mockResolvedValueOnce([
      { hospitalId: 'hosp-1', _sum: { unallocatedAmount: '500' } },
    ]);
    prisma.paymentChannel.findMany.mockResolvedValue([
      { hospitalId: 'hosp-1', code: 'BANK', name: 'Bank Transfer' },
    ]);
    prisma.revenueReport.groupBy
      .mockResolvedValueOnce([
        { hospitalId: 'hosp-1', _max: { periodEnd: new Date('2026-01-31') } },
      ])
      .mockResolvedValueOnce([]);
    prisma.importBatch.groupBy.mockResolvedValueOnce([]);

    const result = await service.overview(user, { months: 6 });

    expect(result.currency).toBe('NGN');
    expect(result.months).toBe(6);
    expect(result.totals.hospitalsInScope).toBe(1);
    expect(result.totals.hospitalsReporting).toBe(1);
    expect(result.hospitals).toHaveLength(1);

    const h = result.hospitals[0];
    expect(h.code).toBe('H01');
    expect(h.name).toBe('General Hospital');
    expect(h.reportedRevenue).toBe('100000.00');
    expect(h.expectedCharge).toBe('5000.00');
    expect(h.receipts).toBe('5000.00');
    expect(h.observations.length).toBeGreaterThan(0);
  });
});
