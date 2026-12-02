import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { ensureRuntimeEnv } from '../config/ensure-env';
import { FormTemplate } from '../entities/form-template.entity';
import { normalizeFormFields } from '../modules/operations/utils/form-contract.util';

const WORK_ORDER_TEMPLATE_ID = 'work_order_daily_completion';

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

const CLIENT_CONFIRMATION_FIELDS: Record<string, unknown>[] = [
  {
    id: 'client_email',
    key: 'clientEmail',
    label: 'Client Email',
    type: 'text',
    required: false,
    placeholder: 'client@company.com',
    dataBinding: { path: 'client.email', optional: true },
    rules: {
      pattern: '^[^\\s@,;<>]+@[^\\s@,;<>]+\\.[^\\s@,;<>]+$',
    },
    ui: {
      section: 'Client Confirmation',
      sectionDescription: 'Email a copy of the signed Work Order to the client',
      layout: 'full',
      keyboardType: 'email-address',
      inputMode: 'email',
      accentColor: '#7c3aed',
      backgroundColor: '#f3e8ff',
      icon: 'mail-outline',
    },
  },
  {
    id: 'send_copy_to_client',
    key: 'sendCopyToClient',
    label:
      'Send a copy of the signed Work Order to the client immediately after submission.',
    type: 'checkbox',
    required: false,
    ui: {
      section: 'Client Confirmation',
      layout: 'full',
      defaultValue: false,
      accentColor: '#7c3aed',
      backgroundColor: '#f3e8ff',
    },
  },
];

export function mergeClientConfirmationFields(currentFields: unknown) {
  const fields = Array.isArray(currentFields) ? currentFields : [];
  const clientConfirmationIds = new Set(
    CLIENT_CONFIRMATION_FIELDS.map((field) => String(field.id)),
  );

  // These two fields are owned by this seed: they are inserted when missing
  // and refreshed when present, so a stale definition (for example a data
  // binding on the checkbox) cannot survive a re-run.
  const mergedFields: Record<string, unknown>[] = [];
  const seenIds = new Set<string>();
  for (const rawField of fields) {
    const field = isRecord(rawField) ? rawField : {};
    const id = typeof field.id === 'string' ? field.id.trim() : '';
    if (id && clientConfirmationIds.has(id)) {
      const replacement = CLIENT_CONFIRMATION_FIELDS.find(
        (candidate) => String(candidate.id) === id,
      );
      if (replacement) {
        mergedFields.push(replacement);
        seenIds.add(id);
        continue;
      }
    }
    mergedFields.push(field);
  }

  const added: string[] = [];
  for (const field of CLIENT_CONFIRMATION_FIELDS) {
    const id = String(field.id);
    if (seenIds.has(id)) continue;
    mergedFields.push(field);
    added.push(id);
  }

  return { fields: normalizeFormFields(mergedFields), added };
}

async function seedWorkOrderClientConfirmation() {
  ensureRuntimeEnv();
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const dataSource = app.get(DataSource);
    const repo = dataSource.getRepository(FormTemplate);
    const existing = await repo.findOne({
      where: { id: WORK_ORDER_TEMPLATE_ID },
    });

    if (!existing) {
      console.log(
        `Work Order template ${WORK_ORDER_TEMPLATE_ID} not found. Skipping.`,
      );
      return;
    }

    const { fields, added } = mergeClientConfirmationFields(existing.fields);
    existing.fields = fields;
    await repo.save(existing);
    console.log(
      added.length > 0
        ? `Work Order client confirmation fields added: ${added.join(', ')}.`
        : 'Work Order client confirmation fields refreshed.',
    );
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  seedWorkOrderClientConfirmation().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
