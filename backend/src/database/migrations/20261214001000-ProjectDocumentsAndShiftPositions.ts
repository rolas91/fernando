import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProjectDocumentsAndShiftPositions20261214001000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("ALTER TABLE projects ADD COLUMN document_urls text[] NOT NULL DEFAULT '{}'");
    await queryRunner.query('ALTER TABLE work_order_shift_roles ADD COLUMN display_order integer');
    await queryRunner.query('ALTER TABLE work_order_shift_role_workers ADD COLUMN display_order integer');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE work_order_shift_role_workers DROP COLUMN display_order');
    await queryRunner.query('ALTER TABLE work_order_shift_roles DROP COLUMN display_order');
    await queryRunner.query('ALTER TABLE projects DROP COLUMN document_urls');
  }
}
