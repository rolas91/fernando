import type { FormTemplate } from '../../../entities/form-template.entity';
import type { FormSubmission } from '../../../entities/form-submission.entity';
import { WorkOrderShift } from '../../../entities/work-order-shift.entity';
import { FormTemplate as FormTemplateEntity } from '../../../entities/form-template.entity';
import type { UserAccessContext } from '../../access/ports/access.port';
import {
  buildWorkOrderPdf,
  FormSubmissionsService,
  findWorkOrderFooterSignatures,
  shouldGenerateSubmissionPdf,
  workOrderPdfTypeChecks,
} from './form-submissions.service';

describe('TimeSheet derived from a Work Order', () => {
  function setup(
    workers: string[],
    standalone: Partial<FormSubmission>[] = [],
  ) {
    const stored = new Map<string, FormSubmission>();
    const target = {
      id: 'timesheet',
      name: 'TimeSheet',
      fields: [{ id: 'hours', type: 'timesheet', label: 'Hours' }],
    };
    const shift = {
      id: 'shift',
      formTemplateIds: [target.id],
      roles: [{ assignedWorkers: workers }],
    };
    const save = jest.fn(async (value: FormSubmission) => {
      stored.set(value.id, value);
      return value;
    });
    const repo = {
      findOneBy: async ({ id }: { id: string }) => stored.get(id) ?? null,
      findBy: async () => [...stored.values(), ...standalone],
      create: (value: FormSubmission) => value,
      save,
    };
    const manager = {
      getRepository(entity: unknown) {
        if (entity === WorkOrderShift) return { findOne: async () => shift };
        if (entity === FormTemplateEntity)
          return { find: async () => [target] };
        return repo;
      },
    };
    const service = Object.assign(
      Object.create(FormSubmissionsService.prototype) as {
        completeTimesheetFromWorkOrder(
          submission: FormSubmission,
          template: FormTemplate,
          allowCreate: boolean,
        ): Promise<void>;
      },
      {
        shiftsQuery: { loadShiftsForWorkOrder: async () => [shift] },
        repo: {
          manager: {
            transaction: async (run: (tx: typeof manager) => Promise<void>) =>
              run(manager),
          },
        },
      },
    );
    const row = {
      workerId: 'worker',
      status: 'completed',
      startTime: '06:00',
      endTime: '14:30',
    };
    const source = {
      id: 'work-order-submission',
      shiftId: shift.id,
      workOrderId: 'work-order',
      data: { time: [row] },
      status: 'submitted',
    } as FormSubmission;
    const workOrder = {
      ...template('Work Order'),
      fields: [{ id: 'time', type: 'timesheet', label: 'Hours' }],
    } as FormTemplate;
    return {
      stored,
      save,
      submit: () =>
        service.completeTimesheetFromWorkOrder(source, workOrder, true),
    };
  }

  it('checks Sales for Daily Crew Sales materials only by exact normalized name', () => {
    const checked = (type: string) => workOrderPdfTypeChecks([], [type])
      .filter((item) => item.checked)
      .map((item) => item.label);
    expect(checked('Daily Crew Sales')).toEqual(['Sales']);
    expect(checked(' DAILY  crew Sales ')).toEqual(['Sales']);
    expect(checked('Daily Crew Sales Return')).toEqual([]);
  });

  it('uses one record across retries and keeps the original submission ID', async () => {
    const { stored, submit } = setup(['worker']);
    await submit();
    await submit();
    expect([...stored.values()]).toEqual([
      expect.objectContaining({
        templateId: 'timesheet',
        status: 'submitted',
        data: expect.objectContaining({
          _sourceWorkOrderSubmissionId: 'work-order-submission',
          hours: [expect.objectContaining({ workerId: 'worker' })],
        }),
      }),
    ]);
  });

  it('does not generate a TimeSheet when assigned workers lack hours', async () => {
    const { save, submit } = setup(['worker', 'other-worker']);
    await submit();
    expect(save).not.toHaveBeenCalled();
  });

  it('preserves a complete standalone TimeSheet', async () => {
    const { save, submit } = setup(
      ['worker'],
      [
        {
          id: 'standalone',
          data: { hours: [{ workerId: 'worker', status: 'completed' }] },
        },
      ],
    );
    await submit();
    expect(save).not.toHaveBeenCalled();
  });
});

function template(category: string): FormTemplate {
  return {
    category,
    name: category,
  } as FormTemplate;
}

function actor(
  role: UserAccessContext['role'],
  permissions: string[] = [],
): UserAccessContext {
  return {
    role,
    permissions,
  } as UserAccessContext;
}

describe('shouldGenerateSubmissionPdf', () => {
  it('does not generate a timesheet PDF for a viewer', () => {
    expect(
      shouldGenerateSubmissionPdf(
        template('timesheet'),
        actor('viewer', [
          'mobile.timesheets.submit',
          'timesheets.write',
          'form-submissions.write',
        ]),
      ),
    ).toBe(false);
  });

  it('does not generate a timesheet PDF for scheduler roles', () => {
    expect(
      shouldGenerateSubmissionPdf(
        template('timesheet'),
        actor('scheduler', ['mobile.timesheets.submit']),
      ),
    ).toBe(false);
  });

  it('does not change PDF generation for other form categories', () => {
    expect(
      shouldGenerateSubmissionPdf(
        template('work_order'),
        actor('viewer', ['mobile.work-orders.submit']),
      ),
    ).toBe(true);
  });
});

describe('findWorkOrderFooterSignatures', () => {
  const signature = {
    type: 'signature-image',
    dataUrl: 'data:image/png;base64,customer-signature',
  };

  it('does not classify an owner/general contractor rep signature as the DR Traffic signature', () => {
    const workOrderTemplate = {
      fields: [
        {
          id: 'owner_general_contractor_rep_signature',
          key: 'ownerGeneralContractorRepSignature',
          label: 'Owner / General Contractor Rep. Signature',
          type: 'signature',
        },
      ],
    } as FormTemplate;

    const result = findWorkOrderFooterSignatures(
      { owner_general_contractor_rep_signature: signature },
      workOrderTemplate,
    );

    expect(result.foremanSignature).toBeUndefined();
    expect(result.customerSignature).toBe(signature);
  });

  it('keeps distinct DR Traffic and customer signatures in their respective slots', () => {
    const drTrafficSignature = {
      type: 'signature-image',
      dataUrl: 'data:image/png;base64,dr-traffic-signature',
    };
    const workOrderTemplate = {
      fields: [
        {
          id: 'dr_traffic_rep_signature',
          label: 'DR Traffic Rep. Signature',
          type: 'signature',
        },
        {
          id: 'customer_approval_signature',
          label: 'Customer Approval Signature',
          type: 'signature',
        },
      ],
    } as FormTemplate;

    const result = findWorkOrderFooterSignatures(
      {
        dr_traffic_rep_signature: drTrafficSignature,
        customer_approval_signature: signature,
      },
      workOrderTemplate,
    );

    expect(result.foremanSignature).toBe(drTrafficSignature);
    expect(result.customerSignature).toBe(signature);
  });

  it('never paints the same signature payload in both footer slots', () => {
    const workOrderTemplate = {
      fields: [
        {
          id: 'employee_signature',
          label: 'Employee Signature',
          type: 'signature',
        },
        {
          id: 'customer_approval_signature',
          label: 'Customer Approval Signature',
          type: 'signature',
        },
      ],
    } as FormTemplate;

    const result = findWorkOrderFooterSignatures(
      {
        employee_signature: signature,
        customer_approval_signature: { ...signature },
      },
      workOrderTemplate,
    );

    expect(result.foremanSignature).toBe(signature);
    expect(result.customerSignature).toBeNull();
  });

  it('maps Lead Signature to the DR Traffic footer slot', () => {
    const leadSignature = {
      type: 'signature-image',
      dataUrl: 'data:image/png;base64,lead-signature',
    };
    const workOrderTemplate = {
      ...template('Work Order'),
      fields: [
        {
          id: 'worker_signature',
          label: 'LEAD SIGNATURE',
          type: 'signature',
        },
      ],
    } as FormTemplate;

    const result = findWorkOrderFooterSignatures(
      { worker_signature: leadSignature },
      workOrderTemplate,
    );

    expect(result.foremanSignature).toBe(leadSignature);
  });

  it('uses explicit PDF Builder mappings before semantic name matching', () => {
    const leadSignature = {
      type: 'signature-image',
      dataUrl: 'data:image/png;base64,mapped-lead-signature',
    };

    const result = findWorkOrderFooterSignatures(
      { arbitrary_signature_field: leadSignature },
      template('Work Order'),
      [],
      { fields: { leadSignature: 'arbitrary_signature_field' } },
    );

    expect(result.foremanSignature).toBe(leadSignature);
  });
});

describe('workOrderPdfTypeChecks', () => {
  it('always returns the five fixed PDF options in their required order', () => {
    expect(workOrderPdfTypeChecks([])).toEqual([
      { label: 'Field Service', checked: false },
      { label: 'Internal Sale', checked: false },
      { label: 'Sales', checked: false },
      { label: 'On Rent', checked: false },
      { label: 'Off Rent', checked: false },
    ]);
  });

  it('checks matching PDF types from materials when the shift has no selected types', () => {
    const checks = workOrderPdfTypeChecks([], ['Sales', 'On Rent', 'Off Rent']);
    const selected = checks
      .filter((item) => item.checked)
      .map((item) => item.label);

    expect(selected).toEqual(['Sales', 'On Rent', 'Off Rent']);
  });

  it.each([
    ['Field Service', 'Field Services'],
    ['Internal Sale', 'Internal Sales'],
    ['Sales', 'Sale'],
    ['On Rent', 'On Rents'],
    ['Off Rent', 'Off Rents'],
  ])('matches both forms of %s without selecting other boxes', (label, variant) => {
    for (const name of [label, variant]) {
      for (const value of [name, ' DAILY  CREW ' + name + ' ']) {
        expect(workOrderPdfTypeChecks([], [value]).filter(item => item.checked))
          .toEqual([{ label, checked: true }]);
      }
    }
  });

  it('accepts singular and plural categories from the shift configuration', () => {
    expect(
      workOrderPdfTypeChecks([' field   service ', 'ON RENT', 'Sale']),
    ).toEqual([
      { label: 'Field Service', checked: true },
      { label: 'Internal Sale', checked: false },
      { label: 'Sales', checked: true },
      { label: 'On Rent', checked: true },
      { label: 'Off Rent', checked: false },
    ]);
  });
});

describe('Work Order PDF Builder layout', () => {
  const submission = {
    id: 'pdf-layout-test',
    workOrderId: 'wo-1',
    projectId: 'project-1',
    shiftId: 'shift-1',
    submittedAt: new Date('2026-08-02T12:00:00Z'),
    data: {},
  } as any;

  it('prints the company logo on every page even with the header disabled', () => {
    const pdf = buildWorkOrderPdf(
      { ...submission, data: { notes: 'Site access instructions '.repeat(80) } },
      template('Work Order'),
      {
        workers: [], equipment: [], workOrderTypes: [],
        materials: [{ description: 'Long material description '.repeat(8), quantity: '1' }],
      },
      { layout: { sections: { header: false } } },
    ).toString('latin1');
    expect(pdf).toContain('FULL TEXT DETAILS');
    expect(pdf).toContain('NOTES - CONTINUED');
    const pages = Number(pdf.match(/\/Count (\d+)/)?.[1]);
    expect(pdf.match(/\/Logo Do/g)).toHaveLength(pages);
  });

  it('keeps template sizes and uses 8.5 pt for notes and materials across pages', () => {
    const content = buildWorkOrderPdf(
      { ...submission, data: { notes: 'Location and registration number '.repeat(60) } },
      template('Work Order'), {
        workers: [], equipment: [], workOrderTypes: [],
        materials: Array.from({ length: 17 }, (_, index) => ({
          identifier: String(index), description: 'Item ' + index, quantity: '10',
        })),
      },
    ).toString('latin1');
    expect(content).toContain('NOTES - CONTINUED');
    expect(content).toContain('MATERIALS - CONTINUED');
    expect(content).toMatch(/ 5\.25 Tf[^\n]*\(EMPLOYEE NAME\)/);
    expect(content).toMatch(/ 6\.75 Tf[^\n]*\(NOTES\)/);
    expect(content).toMatch(/ 8\.5 Tf[^\n]*\(Location and registration/);
    for (const item of [0, 16]) {
      expect(content).toMatch(new RegExp(' 8[.]5 Tf[^\\n]*[(]Item ' + item + '[)]'));
    }
  });

  it('checks Sales from the shift plan or edited usage even when no quantities were submitted initially', () => {
    const render = (plannedMaterials: unknown[], data: object = {}, workOrderTypes: string[] = []) =>
      buildWorkOrderPdf({ ...submission, data }, template('Work Order'), {
        workers: [], equipment: [], materials: [], workOrderTypes,
        shift: { plannedMaterials },
      }).toString('latin1');
    const sales = render([], {}, ['Sales']);
    expect(render([])).not.toBe(sales);
    expect(render([{ type: 'Daily Crew Rental' }, { type: 'Daily Crew Sale' }])).toBe(sales);
    expect(render([], { usage: { materials: [{ type: 'Daily Crew Internal Sales', actualQuantity: 2 }] } }))
      .toBe(render([], {}, ['Internal Sale']));
    expect(render([{ type: 'Daily Crew Sales', estimatedQuantity: 1 }])).toBe(sales);
    expect(render([], { usage: { materials: [{ type: 'Daily Crew Sales', actualQuantity: 2 }] } })).toBe(sales);
    expect(render([{ type: 'Daily Crew Sales Return' }])).toBe(render([]));
  });

  it('uses saved material IDs over stale legacy rows, including after removal', async () => {
    const service = Object.assign(Object.create(FormSubmissionsService.prototype), {
      workOrdersRepo: { findOne: async () => null },
      projectsRepo: { findOne: async () => null },
      materialsRepo: { find: async () => [{ id: 'cones', identifier: '1010', name: 'Cones' }] },
    });
    const type = 'Daily Crew Rental';
    const load = (materials: unknown[]) => service.loadWorkOrderPdfContext({
      ...submission, data: {
        roleMaterialUsage: [{ type, materialId: 'old', actualQuantity: 10 }],
        usage: { materials },
      },
    });
    const context = await load([{ type, actualQuantity: 15 }, { type, materialId: 'cones', actualQuantity: 15 }]);
    expect(context.materials).toEqual([{ type, identifier: '1010', description: '1010 - Cones', quantity: '15' }]);
    expect((await load([])).materials).toEqual([]);
  });

  it('renders client hours over stale submitted OT and includes office notes without internal notes', async () => {
    const service = Object.assign(Object.create(FormSubmissionsService.prototype), {
      workOrdersRepo: { findOne: async () => ({ id: 'wo-1' }) },
      projectsRepo: { findOne: async () => null },
      shiftsQuery: { loadShiftsForWorkOrder: async () => [{
        id: 'shift-1', roles: [{ assignedWorkers: ['w'] }],
        internalTimesheetNotes: 'PRIVATE', clientTimesheetNotes: 'North entrance',
      }] },
      workersRepo: { find: async () => [{ id: 'w', firstName: 'Crew' }] },
      timesheetsRepo: { find: jest.fn(async () => [{
        workerId: 'w', regularHours: '8', overtimeHours: '1.25', lunchTaken: false,
      }]) },
    });
    const item = { ...submission, officeNotes: 'PM 478',
      data: { notes: 'Crew notes', hours: [{ workerId: 'w', ot: 0, startTime: '07:00', endTime: '15:00' }] } };
    const context = await service.loadWorkOrderPdfContext(item);
    expect(service.timesheetsRepo.find).toHaveBeenCalledWith({ where: {
      workOrderId: 'wo-1', shiftId: 'shift-1', variant: 'client',
    } });
    expect(context.workers[0]).toMatchObject({ overtimeHours: 1.25, lunchTaken: false });
    const pdf = buildWorkOrderPdf(item, template('Work Order'), context).toString('latin1');
    expect(pdf).toContain('(1.25)');
    expect(pdf).toContain('Crew notes | North entrance | PM 478');
    expect(pdf).not.toContain('PRIVATE');
  });

  it('continues long client notes without losing unbroken identifiers', () => {
    const pdf = buildWorkOrderPdf(
      { ...submission, officeNotes: 'W'.repeat(1200) + ' LAST-REGISTRATION' },
      template('Work Order'),
      { workers: [], equipment: [], materials: [], workOrderTypes: [], shift: {} },
    ).toString('latin1');
    expect(pdf).toContain('NOTES - CONTINUED');
    expect(pdf).toContain('LAST-REGISTRATION');
  });

  it('sorts crew by total hours and equipment by numeric ID before pagination', () => {
    const workers = ['Short', 'Long', 'Equal'].map((workerName, index) => ({
      workerId: workerName, workerName, roleName: 'Flagger',
      startTime: '07:00', endTime: '15:00',
      regularHours: index ? 7 : 8, overtimeHours: index ? 1.5 : 0,
      doubleTimeHours: index ? 1 : 0,
      lunchTaken: true, breakMinutes: 30, signature: '',
    }));
    const equipment = ['02_16', '01_12', '01_2'].map(identifier => ({
      identifier, description: 'Truck ' + identifier,
    }));
    const pdf = buildWorkOrderPdf(submission, template('Work Order'), {
      workers, equipment, materials: [], workOrderTypes: [],
      shift: { date: '2026-08-02' },
    }, { layout: { workerRows: 1 } }).toString('latin1');
    expect(pdf).toMatch(/\(DT\).*?\(HRS\).*?\(EQUIP ID\)/s);
    expect(pdf).toMatch(/\(Long\).*?\(9\.50\).*?CONTINUED.*?\(Equal\).*?\(9\.50\).*?\(Short\)/s);
    expect(pdf).toMatch(/\(01_2\).*?\(Truck 01_2\).*?\(01_12\).*?CONTINUED.*?\(02_16\)/s);
    expect(workers[0].workerName).toBe('Short');
    expect(equipment[0].identifier).toBe('02_16');
  });

  it('creates a continuation page when labor exceeds configured rows', () => {
    const workers = Array.from({ length: 8 }, (_, index) => ({
      workerId: `worker-${index + 1}`,
      workerName: `Worker ${index + 1}`,
      roleName: index === 0 ? 'Lead' : 'Flagger',
      startTime: '7:00 AM',
      endTime: '4:00 PM',
      regularHours: 8,
      overtimeHours: 0,
      doubleTimeHours: 0,
      lunchTaken: true,
      breakMinutes: 30,
      signature: '',
    }));
    const pdf = buildWorkOrderPdf(
      submission,
      template('Work Order'),
      {
        workers,
        equipment: [],
        materials: [],
        workOrderTypes: [],
        shift: { date: '2026-08-02' },
      },
      {
        layout: {
          workerRows: 7,
          labels: { documentTitle: 'CUSTOM WORK ORDER' },
        },
      },
    ).toString('latin1');

    expect(pdf).toContain('/Count 2');
    expect(pdf).toContain('CUSTOM WORK ORDER');
    expect(pdf).toContain('LABOR & EQUIPMENT - CONTINUED');
  });

  it('creates a continuation page when materials exceed configured rows', () => {
    const materials = Array.from({ length: 14 }, (_, index) => ({
      identifier: `MAT-${index + 1}`,
      description: `Material ${index + 1}`,
      type: index % 2 === 0 ? 'Sales' : 'On Rent',
      quantity: '1',
    }));
    const pdf = buildWorkOrderPdf(
      submission,
      template('Work Order'),
      {
        workers: [],
        equipment: [],
        materials,
        workOrderTypes: [],
        shift: { date: '2026-08-02' },
      },
      { layout: { materialRows: 13 } },
    ).toString('latin1');

    expect(pdf).toContain('/Count 2');
    expect(pdf).toContain('MATERIALS - CONTINUED');
    expect(pdf).toContain('Material 14');
  });

  it('keeps material type labels visible when they fit in the PDF column', () => {
    const pdf = buildWorkOrderPdf(
      submission,
      template('Work Order'),
      {
        workers: [],
        equipment: [],
        materials: [
          {
            identifier: 'MAT-1',
            description: 'Traffic control material',
            type: 'Daily Crew Materials',
            quantity: '10',
          },
        ],
        workOrderTypes: [],
        shift: { date: '2026-08-02' },
      },
      { layout: { materialRows: 13 } },
    ).toString('latin1');

    expect(pdf).toContain('Daily Crew Materials');
    expect(pdf).not.toContain('Daily Crew Ma...');
  });

  it('does not truncate equipment descriptions in the PDF', () => {
    const description = 'Mini Matrix WVT(M)(B) - CMS Boards and Message Boards';
    const pdf = buildWorkOrderPdf(submission, template('Work Order'), {
      workers: [],
      equipment: [
        {
          identifier: '05_05',
          description,
          type: 'On Rent',
          quantity: '1',
        },
      ],
      materials: [],
      workOrderTypes: [],
      shift: { date: '2026-08-02' },
    }).toString('latin1');

    expect(pdf).toContain('CMS Boards and Message Boards');
    expect(pdf).not.toContain('CMS Bo...');
  });

  it('does not truncate material descriptions in the PDF', () => {
    const description = '1101 - Temp Tape Yellow 4 inch 100 Yard Roll';
    const pdf = buildWorkOrderPdf(submission, template('Work Order'), {
      workers: [],
      equipment: [],
      materials: [
        {
          identifier: '1101',
          description,
          type: 'Sales',
          quantity: '1',
        },
      ],
      workOrderTypes: [],
      shift: { date: '2026-08-02' },
    }).toString('latin1');

    expect(pdf).toContain(description);
    expect(pdf).not.toContain('Temp Tape Yellow 4 inch 100...');
  });
});
