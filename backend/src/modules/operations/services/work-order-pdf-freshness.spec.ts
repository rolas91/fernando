import { changedPdfShiftIds } from '../utils/work-order-pdf-changes';
import { FormSubmissionsService } from './form-submissions.service';

function setup() {
  const row = {
    officeNotes: '', id: 'sub', workOrderId: 'a', shiftId: 's', templateId: 'wo',
    status: 'submitted', workOrderNumber: '00725', pdfUrl: 'old.pdf',
    pdfDirtyToken: 'first', data: { sendCopyToClient: true, clientEmail: 'client@example.com' },
  };
  const service = Object.assign(Object.create(FormSubmissionsService.prototype), {
    repo: {
      findOne: jest.fn(async () => ({ ...row })),
      update: jest.fn(async (where, patch) => {
        if ((where.officeNotes !== undefined && where.officeNotes !== row.officeNotes) || where.pdfDirtyToken !== row.pdfDirtyToken) return { affected: 0 };
        Object.assign(row, patch);
        return { affected: 1 };
      }),
    },
    templatesRepo: { findOne: jest.fn(async () => ({ category: 'Work Order' })) },
    shiftsWrite: { assertShiftNotPmApproved: jest.fn() },
    shiftWorkOrderAccess: { assertCanManageShiftWorkOrder: jest.fn() },
    generatePdf: jest.fn(async () => 'new.pdf'),
    deleteGeneratedPdf: jest.fn(),
    realtime: { emitTableUpdated: jest.fn() },
  });
  return { row, service };
}

describe('Work Order PDF freshness', () => {
  it('edits only the mapped mobile note and regenerates without resubmitting or sending email', async () => {
    const { service, row } = setup();
    const actor = { permissions: ['form-submissions.write'] };
    Object.assign(row.data, { field7: 'Gate A', notes: 'Other field' });
    service.companySettings = { findAll: async () => [{ workOrderPdfBuilder: {
      templateId: 'wo', fields: { notes: 'field7' },
    } }] };
    const builder = {
      update: jest.fn().mockReturnThis(), set: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        row.data = JSON.parse(builder.setParameter.mock.calls[0][1]);
        row.pdfDirtyToken = builder.set.mock.calls[0][0].pdfDirtyToken;
        return { affected: 1 };
      }),
    };
    service.repo.createQueryBuilder = () => builder;
    const mail = jest.spyOn(service, 'sendClientWorkOrderCopy');
    const change = { field: 'field7', previous: 'Gate A', value: 'Gate B' };
    await expect(service.saveWorkerNotes('sub', [change], { permissions: [] })).rejects.toThrow('permission');
    await expect(service.saveWorkerNotes('sub', [{ ...change, field: 'notes' }], actor)).rejects.toThrow('text fields');
    await expect(service.saveWorkerNotes('sub', [{ ...change, previous: 'old' }], actor)).rejects.toThrow('changed');
    expect(builder.execute).not.toHaveBeenCalled();
    const saved = await service.saveWorkerNotes('sub', [change], actor);
    expect(saved.data).toMatchObject({ field7: 'Gate B', notes: 'Other field' });
    expect(saved.pdfUrl).toBe('new.pdf');
    expect(saved.pdfDirtyToken).toBeNull();
    expect(mail).not.toHaveBeenCalled();
  });

  it('marks only changed client-facing shifts and skips approved records', () => {
    const rows = ['a', 'b', 'c', 'd'].map(id => ({
      id, date: '2026-12-16', pmApprovedAt: id === 'b' ? 'locked' : null,
    }));
    expect(changedPdfShiftIds(rows, [
      { ...rows[0], internalTimesheetNotes: 'Private' },
      { ...rows[1], shiftName: 'Locked' },
      { ...rows[2], clientTimesheetNotes: 'PM 12' },
      { ...rows[3], roles: [{ roleName: 'Lead', assignedWorkers: ['w'] }] },
    ])).toEqual(['c', 'd']);
  });

  it('keeps crew data and the previous PDF when office notes change', async () => {
    const { service, row } = setup();
    const actor = { permissions: ['form-submissions.write'] };
    const original = { ...row.data };
    const mail = jest.spyOn(service, 'sendClientWorkOrderCopy');
    await expect(service.saveOfficeNotes('sub', 'PM 12', '', { permissions: [] })).rejects.toThrow('permission');
    await service.saveOfficeNotes('sub', ' PM 12 ', '', actor);
    expect(row.officeNotes).toBe('PM 12');
    expect(row.data).toEqual(original);
    expect(row.pdfUrl).toBe('old.pdf');
    expect(row.pdfDirtyToken).not.toBe('first');
    await expect(service.saveOfficeNotes('sub', 'stale', '', actor)).rejects.toThrow('changed');
    expect(mail).not.toHaveBeenCalled();
    expect(service.generatePdf).not.toHaveBeenCalled();
  });

  it('clears only the rendered revision, keeps the WO number and never emails', async () => {
    const { service } = setup();
    const send = jest.spyOn(service, 'sendClientWorkOrderCopy');
    await expect(service.regeneratePdf('sub')).resolves.toMatchObject({
      id: 'sub', workOrderNumber: '00725', pdfDirtyToken: null, pdfUrl: 'new.pdf',
    });
    expect(service.deleteGeneratedPdf).toHaveBeenCalledWith('old.pdf');
    expect(send).not.toHaveBeenCalled();
  });

  it('retains the last PDF on failure', async () => {
    const { service, row } = setup();
    service.generatePdf.mockRejectedValue(new Error('Upload failed'));
    await expect(service.regeneratePdf('sub')).rejects.toThrow('Upload failed');
    expect(service.deleteGeneratedPdf).not.toHaveBeenCalled();
    expect(row.pdfUrl).toBe('old.pdf');
    expect(row.pdfDirtyToken).toBe('first');
  });

  it('rejects a concurrent edit and removes only the superseded render', async () => {
    const { service, row } = setup();
    service.generatePdf.mockImplementation(async () => {
      row.pdfDirtyToken = 'second';
      return 'new.pdf';
    });
    await expect(service.regeneratePdf('sub')).rejects.toThrow('changed');
    expect(row.pdfUrl).toBe('old.pdf');
    expect(row.pdfDirtyToken).toBe('second');
    expect(service.deleteGeneratedPdf).toHaveBeenCalledWith('new.pdf');
  });

  it('never automatically mails a pending revision', async () => {
    const { service, row } = setup();
    await service.sendClientWorkOrderCopy(row);
    expect(service.templatesRepo.findOne).not.toHaveBeenCalled();
  });
});
