import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UnregisterFcmTokenDto {
  @IsString()
  @MaxLength(4096)
  token: string;

  /**
   * Device install that owns the token. When present, every token registered
   * by that device is removed, not only the current one.
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceId?: string;
}
