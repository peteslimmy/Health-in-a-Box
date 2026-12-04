import { Test, TestingModule } from '@nestjs/testing';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { JwtService } from '@nestjs/jwt';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { PrismaService } from '../prisma/prisma.service';

describe('MeController', () => {
  let controller: MeController;
  let service: MeService;

  const mockJwtService = {
    sign: jest.fn(),
    verify: jest.fn(),
  };

  const mockPrisma = {
    $transaction: jest.fn().mockResolvedValue([[], [], [], []]),
    $queryRaw: jest.fn().mockResolvedValue([]),
    hospital: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'hosp-test', code: 'T01', name: 'Test Hospital', currency: 'NGN' },
        ]),
    },
    receivable: {
      groupBy: jest.fn().mockResolvedValue([]),
    },
    payment: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    paymentChannel: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ hospitalId: 'hosp-test', code: 'BANK', name: 'Bank' }]),
    },
    revenueReport: {
      groupBy: jest.fn().mockResolvedValue([]),
    },
    importBatch: {
      groupBy: jest.fn().mockResolvedValue([]),
    },
  };

  const mockJwtAuthGuard = {
    canActivate: jest.fn().mockImplementation((context) => {
      const req = context.switchToHttp().getRequest();
      req.user = {
        id: 'user-1',
        organizationId: 'org-test',
        role: 'ADMIN',
        allHospitals: true,
        hospitalIds: [],
      };
      req.headers = { authorization: 'Bearer test-token' };
      return true;
    }),
  };

  const mockPermissionsGuard = {
    canActivate: jest.fn().mockReturnValue(true),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [MeController],
      providers: [
        MeService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: JwtService, useValue: mockJwtService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(mockJwtAuthGuard)
      .overrideGuard(PermissionsGuard)
      .useValue(mockPermissionsGuard)
      .compile();

    controller = module.get<MeController>(MeController);
    service = module.get<MeService>(MeService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
    expect(service).toBeDefined();
  });

  it('returns overview with mock authorized user', async () => {
    const mockUser = {
      id: 'user-1',
      organizationId: 'org-test',
      role: 'ADMIN',
      allHospitals: true,
      hospitalIds: [],
    } as any;

    const result = await service.overview(mockUser, { months: 6 });

    expect(result).toBeDefined();
    expect(result.currency).toBe('NGN');
    expect(result.months).toBe(6);
    expect(result.totals.hospitalsInScope).toBe(1);
    expect(result.hospitals).toHaveLength(1);
    expect(result.hospitals[0].code).toBe('T01');
    expect(result.hospitals[0].name).toBe('Test Hospital');
  });
});
