import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CommissionMode } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class DepartmentRateDto {
  @ApiProperty()
  @IsUUID()
  departmentId!: string;

  @ApiPropertyOptional({ example: 7.5, description: 'Percentage of reported revenue' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  rate?: number;

  @ApiPropertyOptional({ description: 'No commission on this department' })
  @IsOptional()
  @IsBoolean()
  exempt?: boolean;
}

export class UpdateCommissionDto {
  @ApiProperty({ enum: CommissionMode })
  @IsEnum(CommissionMode)
  mode!: CommissionMode;

  @ApiProperty({ example: '2027-01-01', description: 'First day the rates apply' })
  @IsDateString()
  effectiveFrom!: string;

  @ApiPropertyOptional({
    example: 7.5,
    description: 'General rate, also applied to scheme bills. Omit to leave it unchanged',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  generalRate?: number;

  @ApiPropertyOptional({ type: [DepartmentRateDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => DepartmentRateDto)
  departments?: DepartmentRateDto[];
}
