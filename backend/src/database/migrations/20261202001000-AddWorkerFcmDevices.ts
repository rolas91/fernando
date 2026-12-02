import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWorkerFcmDevices20261202001000 implements MigrationInterface {
  name = 'AddWorkerFcmDevices20261202001000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const hasTable = await queryRunner.hasTable('workers');
    if (!hasTable) return;

    await queryRunner.query(
      'ALTER TABLE "workers" ADD COLUMN IF NOT EXISTS "fcm_devices" jsonb NOT NULL DEFAULT \'{}\'::jsonb',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const hasTable = await queryRunner.hasTable('workers');
    if (!hasTable) return;

    await queryRunner.query(
      'ALTER TABLE "workers" DROP COLUMN IF EXISTS "fcm_devices"',
    );
  }
}
