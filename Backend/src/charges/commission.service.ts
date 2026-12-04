import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChargeRule, CommissionMode, Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { AuditService } from '../common/services/audit.service';
import { AuthUser } from '../common/types/auth-user';
import { dateInTimeZone, dateOnly, parseDate } from '../common/utils/dates';
import { parseRate } from '../common/utils/money';
import { assertHospitalAccess } from '../common/utils/scope';
import { assertSuperAdmin } from '../common/utils/super-admin';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateCommissionDto } from './dto/commission.dto';

type RateValue = { rate: Decimal; exempt: boolean };
type RateView = {
  rate: string;
  exempt: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
};
type Change = { scope: string; from: string | null; to: string | null };

const DAY = 86_400_000;
const label = (rule: { rate: { toString(): string }; isExempt: boolean }) =>
  rule.isExempt ? 'exempt' : `${new Decimal(rule.rate.toString()).toString()}%`;

/**
 * The hospital's commission: one percentage for the whole hospital, or one per department. Rates
 * are ordinary charge rules, so every change applies from a stated date and earlier periods keep
 * the rate they had. Scheme (HMO and NHIS) bills always take the general rate.
 */
@Injectable()
export class CommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(user: AuthUser, hospitalId: string) {
    const hospital = await this.hospital(user, hospitalId);
    const today = parseDate(dateInTimeZone(new Date(), hospital.timezone), 'today');
    const [departments, rules] = await Promise.all([
      this.prisma.department.findMany({
        where: { hospitalId, kind: 'COLLECTION' },
        select: { id: true, code: true, name: true, isActive: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.chargeRule.findMany({
        where: {
          hospitalId,
          isActive: true,
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }],
        },
        orderBy: { effectiveFrom: 'asc' },
      }),
    ]);
    const stateOf = (departmentId: string | null) => {
      const own = rules.filter(
        (rule) => rule.departmentId === departmentId && rule.paymentChannelId === null,
      );
      const current = own.filter((rule) => rule.effectiveFrom <= today).pop();
      const upcoming = own.find((rule) => rule.effectiveFrom > today);
      return { current: this.view(current), upcoming: this.view(upcoming) };
    };
    return {
      mode: hospital.commissionMode,
      since: hospital.commissionModeSince ? dateOnly(hospital.commissionModeSince) : null,
      asAt: dateOnly(today),
      general: stateOf(null),
      departments: departments.map((department) => ({ ...department, ...stateOf(department.id) })),
      /** Rules for particular payment channels are managed with the agreements, not here. */
      channelRules: rules.filter((rule) => rule.paymentChannelId !== null).length,
    };
  }

  async update(user: AuthUser, hospitalId: string, dto: UpdateCommissionDto) {
    assertSuperAdmin(user);
    const hospital = await this.hospital(user, hospitalId);
    const from = parseDate(dto.effectiveFrom, 'effectiveFrom');
    const entries = dto.departments ?? [];
    if (dto.mode === 'UNIFORM' && entries.length > 0) {
      throw new BadRequestException({
        code: 'DEPARTMENT_RATES_NOT_ALLOWED',
        message: 'Department percentages apply only when the commission is set per department',
      });
    }
    const departments = await this.prisma.department.findMany({
      where: { hospitalId, kind: 'COLLECTION' },
      select: { id: true, code: true },
    });
    const codes = new Map(departments.map((d) => [d.id, d.code]));
    const values = new Map<string, RateValue>();
    for (const entry of entries) {
      const code = codes.get(entry.departmentId);
      if (!code) {
        throw new BadRequestException({
          code: 'RULE_SCOPE_INVALID',
          message: 'A department does not belong to this hospital',
        });
      }
      if (values.has(entry.departmentId)) {
        throw new BadRequestException({
          code: 'DEPARTMENT_REPEATED',
          message: `Department ${code} is listed more than once`,
        });
      }
      const exempt = entry.exempt ?? false;
      if (!exempt && entry.rate === undefined) {
        throw new BadRequestException({
          code: 'RATE_REQUIRED',
          message: `Enter a percentage for ${code} or mark it exempt`,
        });
      }
      values.set(entry.departmentId, {
        rate: exempt ? new Decimal(0) : new Decimal(parseRate(entry.rate as number).toString()),
        exempt,
      });
    }
    const general: RateValue | null =
      dto.generalRate === undefined
        ? null
        : { rate: new Decimal(parseRate(dto.generalRate).toString()), exempt: false };
    // Every hospital needs a general rate: it is what scheme bills are charged at.
    if (!general && !(await this.hasGeneralRate(hospitalId, from))) {
      throw new BadRequestException({
        code: 'GENERAL_RATE_REQUIRED',
        message: `Enter the general rate: none applies on ${dateOnly(from)}`,
      });
    }

    const since = this.modeSince(hospital, dto.mode, from);
    await this.prisma.$transaction(
      async (tx) => {
        const changes: Change[] = [];
        let agreement: { id: string; effectiveTo: Date | null } | null = null;
        const agreementFor = async () =>
          (agreement ??= await this.agreementOn(tx, hospitalId, from));

        const apply = async (
          departmentId: string | null,
          scope: string,
          value: RateValue | null,
        ) => {
          const change = await this.applyScope(tx, {
            hospitalId,
            departmentId,
            scope,
            value,
            from,
            agreementFor,
          });
          if (change) changes.push(change);
        };

        if (general) await apply(null, 'General rate', general);
        if (dto.mode === 'UNIFORM') {
          // One rate for the hospital: department percentages stop; exemptions stay.
          for (const department of departments) {
            await apply(department.id, department.code, null);
          }
        } else {
          for (const [departmentId, value] of values) {
            await apply(departmentId, codes.get(departmentId) as string, value);
          }
        }

        await tx.hospital.update({
          where: { id: hospitalId },
          data: { commissionMode: dto.mode, commissionModeSince: since },
        });
        const modeChanged = hospital.commissionMode !== dto.mode;
        if (changes.length === 0 && !modeChanged) return;
        await this.audit.record(
          {
            organizationId: user.organizationId,
            actorId: user.id,
            hospitalId,
            action: 'COMMISSION_UPDATED',
            targetType: 'Hospital',
            targetId: hospitalId,
            summary: `Commission for ${hospital.code} from ${dateOnly(from)}: ${
              dto.mode === 'UNIFORM' ? 'one rate' : 'per department'
            }, ${changes.length} rate change(s)`,
            before: { mode: hospital.commissionMode },
            after: { mode: dto.mode, effectiveFrom: dateOnly(from), changes },
          },
          tx,
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 },
    );
    return this.get(user, hospitalId);
  }

  private async hasGeneralRate(hospitalId: string, on: Date) {
    const count = await this.prisma.chargeRule.count({
      where: {
        hospitalId,
        departmentId: null,
        paymentChannelId: null,
        isActive: true,
        effectiveFrom: { lte: on },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: on } }],
      },
    });
    return count > 0;
  }

  /** The first day whose reports follow the mode. Null means every period. */
  private modeSince(
    hospital: { commissionMode: CommissionMode; commissionModeSince: Date | null },
    mode: CommissionMode,
    from: Date,
  ) {
    if (mode === 'UNIFORM') return null;
    if (hospital.commissionMode !== mode) return from;
    const current = hospital.commissionModeSince;
    return current && from < current ? from : current;
  }

  private async applyScope(
    tx: Prisma.TransactionClient,
    input: {
      hospitalId: string;
      departmentId: string | null;
      scope: string;
      value: RateValue | null;
      from: Date;
      agreementFor: () => Promise<{ id: string; effectiveTo: Date | null }>;
    },
  ): Promise<Change | null> {
    const { hospitalId, departmentId, scope, value, from } = input;
    const found = await tx.chargeRule.findMany({
      where: {
        hospitalId,
        departmentId,
        paymentChannelId: null,
        isActive: true,
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
      },
      orderBy: { effectiveFrom: 'asc' },
    });
    // Closing department rates leaves exemptions in place.
    const rules = value ? found : found.filter((rule) => !rule.isExempt);
    if (!value && rules.length === 0) return null;
    if (value && rules.length === 1) {
      const only = rules[0];
      const unchanged =
        only.effectiveFrom <= from &&
        only.isExempt === value.exempt &&
        value.rate.equals(only.rate.toString());
      if (unchanged) return null;
    }

    const earlier = rules.filter((rule) => rule.effectiveFrom < from);
    const replaced = rules.filter((rule) => rule.effectiveFrom >= from);
    for (const rule of replaced) {
      const used = await tx.chargeLine.count({
        where: { ruleId: rule.id, chargeRun: { status: { not: 'CANCELLED' } } },
      });
      if (used > 0) {
        throw new ConflictException({
          code: 'RATE_ALREADY_USED',
          message: `${scope}: the rate starting ${dateOnly(
            rule.effectiveFrom,
          )} has already been used in a charge run. Choose a later effective date`,
        });
      }
      await tx.chargeRule.update({ where: { id: rule.id }, data: { isActive: false } });
    }
    for (const rule of earlier) {
      await tx.chargeRule.update({
        where: { id: rule.id },
        data: { effectiveTo: new Date(from.getTime() - DAY) },
      });
    }
    const previous = rules[rules.length - 1];
    if (value) {
      const agreement = await input.agreementFor();
      await tx.chargeRule.create({
        data: {
          hospitalId,
          agreementId: agreement.id,
          departmentId,
          name: departmentId ? `Commission: ${scope}` : 'Service charge (hospital default)',
          basis: 'PERCENTAGE',
          rate: new Prisma.Decimal(value.rate.toString()),
          isExempt: value.exempt,
          effectiveFrom: from,
          effectiveTo: agreement.effectiveTo,
          priority: 0,
          rounding: 'HALF_UP',
          isActive: true,
        },
      });
    }
    return {
      scope,
      from: previous ? label(previous) : null,
      to: value ? label({ rate: value.rate, isExempt: value.exempt }) : null,
    };
  }

  /** The active agreement covering the date, created when the hospital has none. */
  private async agreementOn(tx: Prisma.TransactionClient, hospitalId: string, from: Date) {
    const existing = await tx.commercialAgreement.findFirst({
      where: {
        hospitalId,
        status: 'ACTIVE',
        effectiveFrom: { lte: from },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
      },
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true, effectiveTo: true },
    });
    if (existing) return existing;
    return tx.commercialAgreement.create({
      data: { hospitalId, name: 'Commission rates', effectiveFrom: from, status: 'ACTIVE' },
      select: { id: true, effectiveTo: true },
    });
  }

  private view(rule: ChargeRule | undefined): RateView | null {
    if (!rule) return null;
    return {
      rate: new Decimal(rule.rate.toString()).toString(),
      exempt: rule.isExempt,
      effectiveFrom: dateOnly(rule.effectiveFrom),
      effectiveTo: rule.effectiveTo ? dateOnly(rule.effectiveTo) : null,
    };
  }

  private async hospital(user: AuthUser, id: string) {
    const hospital = await this.prisma.hospital.findFirst({
      where: { id, organizationId: user.organizationId },
      select: {
        id: true,
        code: true,
        timezone: true,
        commissionMode: true,
        commissionModeSince: true,
      },
    });
    if (!hospital) throw new NotFoundException('Hospital not found');
    assertHospitalAccess(user, hospital.id);
    return hospital;
  }
}
