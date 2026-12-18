import { MigrationInterface, QueryRunner } from 'typeorm';

export class WorkOrderClientNotes20261217001000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query("ALTER TABLE form_submissions ADD COLUMN office_notes text NOT NULL DEFAULT ''");
    await runner.query(`
      CREATE FUNCTION invalidate_assignment_pdfs() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE form_submissions f SET pdf_dirty_token = gen_random_uuid()
        FROM form_templates t, work_order_shifts s
        WHERE f.work_order_id = NEW.id AND f.pdf_url <> ''
          AND s.work_order_id = NEW.id AND s.id = f.shift_id AND s.pm_approved_at IS NULL
          AND t.id = f.template_id
          AND (t.category ~* 'work[ _-]*order' OR t.name ~* 'work[ _-]*order');
        RETURN NULL;
      END;
      $$`);
    await runner.query(`
      CREATE TRIGGER assignment_pdf_freshness AFTER UPDATE ON work_orders
      FOR EACH ROW WHEN (
        ROW(OLD.title, OLD.project_id, OLD.order_number, OLD.notes, OLD.dispatch_note,
            OLD.assignment_address, OLD.requester_name, OLD.contact_email, OLD.contact_phone_number)
        IS DISTINCT FROM
        ROW(NEW.title, NEW.project_id, NEW.order_number, NEW.notes, NEW.dispatch_note,
            NEW.assignment_address, NEW.requester_name, NEW.contact_email, NEW.contact_phone_number)
      ) EXECUTE FUNCTION invalidate_assignment_pdfs()`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TRIGGER assignment_pdf_freshness ON work_orders');
    await runner.query('DROP FUNCTION invalidate_assignment_pdfs()');
    await runner.query('ALTER TABLE form_submissions DROP COLUMN office_notes');
  }
}
