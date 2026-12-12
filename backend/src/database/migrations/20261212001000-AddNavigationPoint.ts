import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNavigationPoint20261212001000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE work_orders ADD COLUMN navigation_point jsonb',
    );
    await queryRunner.query(
      'ALTER TABLE work_order_shifts ADD COLUMN navigation_point jsonb',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE work_order_shifts DROP COLUMN navigation_point',
    );
    await queryRunner.query(
      'ALTER TABLE work_orders DROP COLUMN navigation_point',
    );
  }
}
