import { isProjectDocument } from '@/lib/projectDocuments';
import { documentFileName } from '@/lib/documentFileName';
import React, { useMemo, useRef, useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { dbDeleteWorkOrderFile, dbUploadWorkOrderFiles } from '@/lib/db';
import { Loader2, Paperclip, Trash2, Upload, ExternalLink } from 'lucide-react';

type WorkOrderFileUploadsFieldProps = {
  value: string[];
  onChange: (urls: string[]) => void;
  workOrderId?: string;
  projectLibrary?: boolean;
  projectDocuments?: string[];
  label?: string;
  helperText?: string;
};

const getFileNameFromUrl = documentFileName;

const WorkOrderFileUploadsField: React.FC<WorkOrderFileUploadsFieldProps> = ({
  value,
  onChange,
  workOrderId,
  projectLibrary = false,
  projectDocuments = [],
  label = 'File Uploads',
  helperText = 'Upload files. Each file is available immediately after upload.',
}) => {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [deletingUrl, setDeletingUrl] = useState<string | null>(null);

  const files = useMemo(
    () => (Array.isArray(value) ? value.filter(Boolean) : []),
    [value],
  );

  // A project can change while an assignment upload is in flight.
  const latestFiles = useRef(files);
  React.useEffect(() => {
    latestFiles.current = files;
  }, [files]);

  const handleSelectFiles = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const nextFiles = Array.from(event.target.files || []);
    event.target.value = '';
    if (nextFiles.length === 0) return;

    setIsUploading(true);
    try {
      const uploaded = await dbUploadWorkOrderFiles(nextFiles, projectLibrary ? 'project-documents' : workOrderId);
      const nextUrls = [...latestFiles.current];
      uploaded.forEach((item) => {
        if (!nextUrls.includes(item.url)) nextUrls.push(item.url);
      });
      onChange(nextUrls);
      toast({
        title: 'Files uploaded',
        description: `${uploaded.length} file${uploaded.length === 1 ? '' : 's'} uploaded successfully.`,
      });
    } catch (error) {
      toast({
        title: 'Upload failed',
        description:
          error instanceof Error
            ? error.message
            : 'The selected files could not be uploaded.',
        variant: 'destructive',
      });
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveFile = async (url: string) => {
    if (projectLibrary || isProjectDocument(url)) {
      onChange(files.filter((item) => item !== url));
      return;
    }
    setDeletingUrl(url);
    try {
      await dbDeleteWorkOrderFile(url);
      onChange(latestFiles.current.filter((item) => item !== url));
      toast({ title: 'File removed' });
    } catch (error) {
      toast({
        title: 'Could not remove file',
        description:
          error instanceof Error
            ? error.message
            : 'The file could not be removed.',
        variant: 'destructive',
      });
    } finally {
      setDeletingUrl(null);
    }
  };

  const uploads = files.filter((url) => !projectDocuments.includes(url));
  return (
    <div>
      {projectDocuments.length > 0 && (
        <fieldset className="mb-4 rounded-lg border border-gray-200 p-3" disabled={isUploading || !!deletingUrl}>
          <legend className="px-1 text-xs font-semibold text-gray-700">Project documents</legend>
          <p className="mb-2 text-xs text-gray-500">Select the files to include in this assignment only.</p>
          {projectDocuments.map((url) => (
            <div key={url} className="flex items-center gap-3 py-1 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="checkbox" checked={files.includes(url)}
                  onChange={(event) => onChange(event.target.checked
                    ? [...files, url] : files.filter((item) => item !== url))} />
                <span className="break-all">{documentFileName(url)}</span>
              </label>
              <a href={url} target="_blank" rel="noreferrer" className="text-blue-700">View</a>
            </div>
          ))}
        </fieldset>
      )}
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <label className="block text-xs font-semibold text-gray-600">
          {label}
        </label>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={isUploading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
        >
          {isUploading ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Upload size={12} />
          )}
          {isUploading ? 'Uploading...' : 'Add files'}
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        onChange={handleSelectFiles}
        className="hidden"
      />
      <p className="text-[11px] text-gray-500 mb-2">{helperText}</p>
      <div className="rounded-xl border border-gray-200 bg-gray-50/70">
        {uploads.length === 0 ? (
          <div className="flex items-center gap-2 px-3 py-3 text-sm text-gray-500">
            <Paperclip size={14} className="text-gray-400" />
            No files uploaded yet.
          </div>
        ) : (
          <div className="divide-y divide-gray-200">
            {uploads.map((url) => {
              const fileName = getFileNameFromUrl(url);
              const isDeleting = deletingUrl === url;
              return (
                <div key={url} className="flex items-center gap-3 px-3 py-2.5">
                  <Paperclip
                    size={14}
                    className="text-gray-400 flex-shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-gray-700">
                      {fileName}
                    </p>
                    <p className="truncate text-[11px] text-gray-500">{url}</p>
                  </div>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-white"
                  >
                    <ExternalLink size={12} />
                    View
                  </a>
                  <button
                    type="button"
                    onClick={() => handleRemoveFile(url)}
                    disabled={isDeleting}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"
                  >
                    {isDeleting ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Trash2 size={12} />
                    )}
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default WorkOrderFileUploadsField;
