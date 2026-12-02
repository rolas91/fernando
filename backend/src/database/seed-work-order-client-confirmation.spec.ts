jest.mock('../app.module', () => ({ AppModule: class {} }));

import { mergeClientConfirmationFields } from './seed-work-order-client-confirmation';

describe('mergeClientConfirmationFields', () => {
  const existingWorkOrderFields = [
    { id: 'notes', label: 'Notes', type: 'textarea' },
    {
      id: 'send_copy_to_client',
      label: 'Send a copy of the signed Work Order to the client.',
      type: 'checkbox',
      dataBinding: { path: 'client.email', optional: true },
      ui: { section: 'Client Confirmation', layout: 'full' },
    },
  ];

  it('adds the client confirmation fields when they are missing', () => {
    const { fields, added } = mergeClientConfirmationFields([
      { id: 'notes', label: 'Notes', type: 'textarea' },
    ]);

    expect(added).toEqual(['client_email', 'send_copy_to_client']);
    expect(fields.map((field) => field.id)).toEqual([
      'notes',
      'client_email',
      'send_copy_to_client',
    ]);
  });

  it('refreshes the checkbox so it starts unchecked and without binding', () => {
    const { fields, added } = mergeClientConfirmationFields(
      existingWorkOrderFields,
    );

    expect(added).toEqual(['client_email']);
    const checkbox = fields.find((field) => field.id === 'send_copy_to_client');
    expect(checkbox?.type).toBe('checkbox');
    expect(checkbox?.dataBinding).toBeUndefined();
    expect(checkbox?.ui?.defaultValue).toBe(false);
  });

  it('keeps the email field bound to the client email', () => {
    const { fields } = mergeClientConfirmationFields(existingWorkOrderFields);

    const email = fields.find((field) => field.id === 'client_email');
    expect(email?.dataBinding?.path).toBe('client.email');
  });

  it('keeps the other fields of the Work Order template untouched', () => {
    const { fields } = mergeClientConfirmationFields(existingWorkOrderFields);

    expect(fields[0]).toMatchObject({ id: 'notes', type: 'textarea' });
  });
});
