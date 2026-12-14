import { MigrationInterface, QueryRunner } from 'typeorm';

export class WorkOrderPdfFreshness20261214002000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE form_submissions ADD COLUMN pdf_dirty_token uuid');
    // The token changes with every edit, including edits during PDF rendering.
    await queryRunner.query(`
      CREATE FUNCTION invalidate_work_order_pdf() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        target timesheets%ROWTYPE;
      BEGIN
        IF TG_OP = 'DELETE' THEN target := OLD; ELSE target := NEW; END IF;
        IF target.variant <> 'client' OR target.shift_id = '' THEN RETURN NULL; END IF;
        IF TG_OP = 'UPDATE' AND
          ROW(OLD.worker_id, OLD.clock_in, OLD.clock_out, OLD.lunch_taken,
              OLD.break_minutes, OLD.regular_hours, OLD.overtime_hours,
              OLD.double_time_hours, OLD.signature, OLD.notes, OLD.employee_note)
          IS NOT DISTINCT FROM
          ROW(NEW.worker_id, NEW.clock_in, NEW.clock_out, NEW.lunch_taken,
              NEW.break_minutes, NEW.regular_hours, NEW.overtime_hours,
              NEW.double_time_hours, NEW.signature, NEW.notes, NEW.employee_note)
        THEN RETURN NULL; END IF;
        UPDATE form_submissions f SET pdf_dirty_token = gen_random_uuid()
        FROM form_templates t
        WHERE f.template_id = t.id AND f.work_order_id = target.work_order_id
          AND f.shift_id = target.shift_id AND f.pdf_url <> ''
          AND (t.category ~* 'work[ _-]*order' OR t.name ~* 'work[ _-]*order')
          AND NOT EXISTS (
            SELECT 1 FROM work_order_shifts s WHERE s.id = target.shift_id
              AND s.work_order_id = target.work_order_id AND s.pm_approved_at IS NOT NULL
          );
        RETURN NULL;
      END;
      $$`);
    await queryRunner.query(`
      CREATE TRIGGER timesheet_pdf_freshness AFTER INSERT OR UPDATE OR DELETE ON timesheets
      FOR EACH ROW EXECUTE FUNCTION invalidate_work_order_pdf()`);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query('DROP TRIGGER timesheet_pdf_freshness ON timesheets');
    await queryRunner.query('DROP FUNCTION invalidate_work_order_pdf()');
    await queryRunner.query('ALTER TABLE form_submissions DROP COLUMN pdf_dirty_token');
  }
}
