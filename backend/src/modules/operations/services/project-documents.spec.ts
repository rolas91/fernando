import { validate } from 'class-validator';
import { UpdateProjectDto } from '../dto/update-project.dto';
import { SpacesStorageService } from './spaces-storage.service';

describe('Project documents', () => {
  const base = 'https://files.example.com';
  const shared = base + '/prefix/work-orders/project-documents/2026-12-14/plan.pdf';
  const local = base + '/prefix/work-orders/draft/2026-12-14/extra.pdf';

  it('keeps assignment-only uploads out of the shared library', async () => {
    const dto = new UpdateProjectDto();
    dto.documentUrls = [shared];
    expect(await validate(dto)).toEqual([]);
    dto.documentUrls = [local];
    expect(await validate(dto)).toHaveLength(1);
  });

  it('protects shared files while retaining ordinary assignment deletion', async () => {
    const storage = new SpacesStorageService({ get: () => base } as never);
    const remove = jest.fn();
    Object.assign(storage, { deleteObject: remove });
    await storage.deletePublicFileByUrl(shared);
    expect(remove).not.toHaveBeenCalled();
    await storage.deletePublicFileByUrl(local);
    expect(remove).toHaveBeenCalledWith('prefix/work-orders/draft/2026-12-14/extra.pdf');
  });
});
