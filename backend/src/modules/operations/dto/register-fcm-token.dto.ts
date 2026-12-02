import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class RegisterFcmTokenDto {
  @IsString()
  @MaxLength(4096)
  token: string;

  @IsOptional()
  @IsString()
  @IsIn(['android', 'ios', 'web', 'unknown'])
  platform?: 'android' | 'ios' | 'web' | 'unknown';

  /**
   * Stable id of the device install that owns the token. It lets the backend
   * replace the previous token of the same device (token rotation) and lets a
   * sign-out remove every token registered by that device.
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceId?: string;
}
