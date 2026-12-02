import { BadRequestException } from '@nestjs/common';
import {
  canonicalDataBindingPath,
  type FormFieldDataBinding,
} from './form-data-binding.registry';

export type { FormFieldDataBinding };

export const FORM_CONTRACT_VERSION = '1.0.0';

type FieldType =
  | 'text'
  | 'number'
  | 'dropdown'
  | 'checkbox'
  | 'signature'
  | 'photo'
  | 'attachment'
  | 'date'
  | 'textarea'
  | 'time'
  | 'timesheet'
  | 'resource_usage'
  | 'work_order_types'
  | 'email';

type FieldRules = {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  allowMultiple?: boolean;
  maxSelections?: number;
  minDate?: string;
  maxDate?: string;
  maxPhotos?: number;
  maxFiles?: number;
  maxFileSizeMb?: number;
  acceptedMimeTypes?: string[];
  hiddenForMobileRoles?: string[];
  requiresShiftWorkOrderAccessOnMobile?: boolean;
};

type FieldUi = {
  keyboardType?: 'default' | 'numeric' | 'email-address' | 'phone-pad';
  inputMode?: 'text' | 'decimal' | 'numeric' | 'email' | 'tel';
  section?: string;
  sectionDescription?: string;
  helperText?: string;
  layout?: 'full' | 'half';
  defaultValue?: string | number | boolean;
  lunchTakenDefault?: boolean;
  quickTags?: string[];
  tagTone?: 'blue' | 'amber' | 'slate';
  containerClassName?: string;
  labelClassName?: string;
  inputClassName?: string;
  accentColor?: string;
  backgroundColor?: string;
  icon?: string;
};

export type DynamicFormField = {
  id: string;
  key?: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
  rules?: FieldRules;
  ui?: FieldUi;
  version?: string;
  dataBinding?: FormFieldDataBinding;
};

const SUPPORTED_TYPES: FieldType[] = [
  'text',
  'number',
  'dropdown',
  'checkbox',
  'signature',
  'photo',
  'attachment',
  'date',
  'textarea',
  'time',
  'timesheet',
  'resource_usage',
  'work_order_types',
  'email',
];

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const values = value
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter((x) => x.length > 0);
  return values.length > 0 ? Array.from(new Set(values)) : undefined;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function normalizeRules(
  type: FieldType,
  input: unknown,
): FieldRules | undefined {
  if (!isRecord(input)) return undefined;

  const rules: FieldRules = {};
  const minLength = asNumber(input.minLength);
  const maxLength = asNumber(input.maxLength);
  const pattern = asString(input.pattern).trim();
  const min = asNumber(input.min);
  const max = asNumber(input.max);
  const step = asNumber(input.step);
  const maxSelections = asNumber(input.maxSelections);
  const minDate = asString(input.minDate).trim();
  const maxDate = asString(input.maxDate).trim();
  const maxPhotos = asNumber(input.maxPhotos);
  const maxFiles = asNumber(input.maxFiles);
  const maxFileSizeMb = asNumber(input.maxFileSizeMb);
  const acceptedMimeTypes = asStringArray(input.acceptedMimeTypes);
  const hiddenForMobileRoles = asStringArray(input.hiddenForMobileRoles);
  const requiresShiftWorkOrderAccessOnMobile = asBoolean(
    input.requiresShiftWorkOrderAccessOnMobile,
    false,
  );

  if (type === 'text' || type === 'textarea' || type === 'email') {
    if (minLength !== undefined) rules.minLength = minLength;
    if (maxLength !== undefined) rules.maxLength = maxLength;
    if (pattern) rules.pattern = pattern;
  }

  if (type === 'number') {
    if (min !== undefined) rules.min = min;
    if (max !== undefined) rules.max = max;
    if (step !== undefined) rules.step = step;
    rules.integer = asBoolean(input.integer, false);
  }

  if (type === 'dropdown') {
    rules.allowMultiple = asBoolean(input.allowMultiple, false);
    if (maxSelections !== undefined) rules.maxSelections = maxSelections;
  }

  if (type === 'date') {
    if (minDate) rules.minDate = minDate;
    if (maxDate) rules.maxDate = maxDate;
  }

  if (type === 'photo') {
    if (maxPhotos !== undefined) rules.maxPhotos = maxPhotos;
    if (maxFileSizeMb !== undefined) rules.maxFileSizeMb = maxFileSizeMb;
    if (acceptedMimeTypes) rules.acceptedMimeTypes = acceptedMimeTypes;
  }

  if (type === 'attachment') {
    if (maxFiles !== undefined) rules.maxFiles = maxFiles;
    if (maxFileSizeMb !== undefined) rules.maxFileSizeMb = maxFileSizeMb;
    if (acceptedMimeTypes) rules.acceptedMimeTypes = acceptedMimeTypes;
  }

  if (type === 'signature') {
    if (hiddenForMobileRoles) {
      rules.hiddenForMobileRoles = hiddenForMobileRoles;
    }
    if (requiresShiftWorkOrderAccessOnMobile) {
      rules.requiresShiftWorkOrderAccessOnMobile = true;
    }
  }

  return Object.keys(rules).length > 0 ? rules : undefined;
}

function normalizeUi(type: FieldType, input: unknown): FieldUi | undefined {
  const ui: FieldUi = {};
  if (!isRecord(input)) {
    if (type === 'number') {
      ui.keyboardType = 'numeric';
      ui.inputMode = 'decimal';
    }
    return Object.keys(ui).length > 0 ? ui : undefined;
  }

  const keyboardType = asString(
    input.keyboardType,
  ).trim() as FieldUi['keyboardType'];
  const inputMode = asString(input.inputMode).trim() as FieldUi['inputMode'];
  const section = asString(input.section).trim();
  const sectionDescription = asString(input.sectionDescription).trim();
  const helperText = asString(input.helperText).trim();
  const layout = asString(input.layout).trim() as FieldUi['layout'];
  const quickTags = asStringArray(input.quickTags);
  const tagTone = asString(input.tagTone).trim() as FieldUi['tagTone'];
  const containerClassName = asString(input.containerClassName).trim();
  const labelClassName = asString(input.labelClassName).trim();
  const inputClassName = asString(input.inputClassName).trim();
  const accentColor = asString(input.accentColor).trim();
  const backgroundColor = asString(input.backgroundColor).trim();
  const icon = asString(input.icon).trim();

  if (keyboardType) ui.keyboardType = keyboardType;
  if (inputMode) ui.inputMode = inputMode;
  if (section) ui.section = section;
  if (sectionDescription) ui.sectionDescription = sectionDescription;
  if (helperText) ui.helperText = helperText;
  if (layout === 'full' || layout === 'half') ui.layout = layout;
  if (
    typeof input.defaultValue === 'string' ||
    typeof input.defaultValue === 'number' ||
    typeof input.defaultValue === 'boolean'
  ) {
    ui.defaultValue =
      type === 'checkbox'
        ? input.defaultValue === true ||
          (typeof input.defaultValue === 'string' &&
            input.defaultValue.trim().toLowerCase() === 'true')
        : input.defaultValue;
  }
  if (typeof input.lunchTakenDefault === 'boolean') {
    ui.lunchTakenDefault = input.lunchTakenDefault;
  }
  if (quickTags) ui.quickTags = quickTags;
  if (tagTone === 'blue' || tagTone === 'amber' || tagTone === 'slate')
    ui.tagTone = tagTone;
  if (containerClassName) ui.containerClassName = containerClassName;
  if (labelClassName) ui.labelClassName = labelClassName;
  if (inputClassName) ui.inputClassName = inputClassName;
  if (HEX_COLOR_RE.test(accentColor)) ui.accentColor = accentColor;
  if (HEX_COLOR_RE.test(backgroundColor)) ui.backgroundColor = backgroundColor;
  if (icon) ui.icon = icon;

  if (Object.keys(ui).length === 0 && type === 'number') {
    ui.keyboardType = 'numeric';
    ui.inputMode = 'decimal';
  }

  return Object.keys(ui).length > 0 ? ui : undefined;
}

function normalizeDataBinding(raw: unknown): FormFieldDataBinding | undefined {
  if (!isRecord(raw)) return undefined;
  const path = canonicalDataBindingPath(asString(raw.path));
  if (!path) return undefined;
  return {
    path,
    optional: asBoolean(raw.optional, true),
    editable: asBoolean(raw.editable, true),
  };
}

export function normalizeFormFields(rawFields: unknown): DynamicFormField[] {
  if (!Array.isArray(rawFields)) return [];

  return rawFields.map((rawField, index) => {
    const raw = isRecord(rawField) ? rawField : {};
    const rawType = asString(raw.type).trim() as FieldType;
    const type = SUPPORTED_TYPES.includes(rawType) ? rawType : 'text';
    const label =
      asString(raw.label, `Field ${index + 1}`).trim() || `Field ${index + 1}`;
    const id =
      asString(raw.id).trim() ||
      asString(raw.key).trim() ||
      `field_${index + 1}`;
    const options =
      type === 'dropdown' || type === 'work_order_types'
        ? asStringArray(raw.options)
        : undefined;

    return {
      id,
      key: asString(raw.key).trim() || id,
      label,
      type,
      required: asBoolean(raw.required, false),
      placeholder: asString(raw.placeholder).trim() || undefined,
      options,
      rules: normalizeRules(type, raw.rules),
      ui: normalizeUi(type, raw.ui),
      version: FORM_CONTRACT_VERSION,
      // A checkbox holds a boolean, so it can never consume a bound path
      // (every binding path resolves to text). Leaving the binding attached
      // would prefill the checkbox with a string and break its default.
      dataBinding:
        type === 'checkbox' ? undefined : normalizeDataBinding(raw.dataBinding),
    };
  });
}

function isValueEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new BadRequestException(message);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{2}:\d{2}$/;

export function validateSubmissionAgainstFields(
  fields: DynamicFormField[],
  data: Record<string, unknown> | undefined,
  options?: {
    mobileRole?: string;
    canManageShiftWorkOrder?: boolean;
  },
) {
  const payload = data || {};
  const mobileRole = options?.mobileRole?.trim().toLowerCase() || '';

  for (const field of fields) {
    const legacyShiftAccessRule =
      field.type === 'signature' &&
      field.rules?.hiddenForMobileRoles
        ?.map((role) => role.trim().toLowerCase())
        .includes('viewer');
    const requiresShiftAccess =
      field.rules?.requiresShiftWorkOrderAccessOnMobile ||
      legacyShiftAccessRule;
    if (requiresShiftAccess && !options?.canManageShiftWorkOrder) continue;

    const hiddenForRole = field.rules?.hiddenForMobileRoles
      ?.map((role) => role.trim().toLowerCase())
      .filter((role) => !(legacyShiftAccessRule && role === 'viewer'))
      .includes(mobileRole);
    if (hiddenForRole) continue;

    const value = payload[field.id] ?? payload[field.label];
    if (field.required && isValueEmpty(value)) {
      throw new BadRequestException(`Field "${field.label}" is required`);
    }

    if (isValueEmpty(value)) continue;

    if (
      field.type === 'text' ||
      field.type === 'textarea' ||
      field.type === 'email'
    ) {
      if (typeof value !== 'string') {
        throw new BadRequestException(
          `Field "${field.label}" must be a string`,
        );
      }
      const stringValue = value;
      if (field.rules?.minLength !== undefined) {
        assert(
          stringValue.length >= field.rules.minLength,
          `Field "${field.label}" must have at least ${field.rules.minLength} characters`,
        );
      }
      if (field.rules?.maxLength !== undefined) {
        assert(
          stringValue.length <= field.rules.maxLength,
          `Field "${field.label}" exceeds ${field.rules.maxLength} characters`,
        );
      }
      if (field.rules?.pattern) {
        const re = new RegExp(field.rules.pattern);
        assert(
          re.test(stringValue),
          `Field "${field.label}" format is invalid`,
        );
      }
    }

    if (field.type === 'number') {
      const parsed = asNumber(value);
      assert(parsed !== undefined, `Field "${field.label}" must be numeric`);
      const numericValue = parsed as number;
      if (field.rules?.integer) {
        assert(
          Number.isInteger(numericValue),
          `Field "${field.label}" must be an integer value`,
        );
      }
      if (field.rules?.min !== undefined) {
        assert(
          numericValue >= field.rules.min,
          `Field "${field.label}" must be >= ${field.rules.min}`,
        );
      }
      if (field.rules?.max !== undefined) {
        assert(
          numericValue <= field.rules.max,
          `Field "${field.label}" must be <= ${field.rules.max}`,
        );
      }
    }

    if (field.type === 'dropdown') {
      const allowMultiple = field.rules?.allowMultiple === true;
      if (allowMultiple) {
        assert(Array.isArray(value), `Field "${field.label}" must be an array`);
        const selectedValues = value as unknown[];
        if (field.rules?.maxSelections !== undefined) {
          assert(
            selectedValues.length <= field.rules.maxSelections,
            `Field "${field.label}" allows max ${field.rules.maxSelections} selections`,
          );
        }
        if (field.options && field.options.length > 0) {
          for (const option of selectedValues) {
            assert(
              typeof option === 'string' && field.options.includes(option),
              `Field "${field.label}" contains invalid option "${String(option)}"`,
            );
          }
        }
      } else {
        if (typeof value !== 'string') {
          throw new BadRequestException(
            `Field "${field.label}" must be a string`,
          );
        }
        const selectedValue = value;
        if (field.options && field.options.length > 0) {
          assert(
            field.options.includes(selectedValue),
            `Field "${field.label}" has an unsupported option`,
          );
        }
      }
    }

    if (field.type === 'checkbox') {
      assert(
        typeof value === 'boolean',
        `Field "${field.label}" must be boolean`,
      );
    }

    if (field.type === 'work_order_types') {
      assert(
        Array.isArray(value) &&
          value.every((entry) => typeof entry === 'string' && entry.trim()),
        `Field "${field.label}" must be a list of Work Order Types`,
      );
    }

    if (field.type === 'date') {
      assert(
        typeof value === 'string' && ISO_DATE_RE.test(value),
        `Field "${field.label}" must use YYYY-MM-DD`,
      );
    }

    if (field.type === 'time') {
      assert(
        typeof value === 'string' && HHMM_RE.test(value),
        `Field "${field.label}" must use HH:mm`,
      );
    }

    if (field.type === 'signature') {
      const valid =
        (typeof value === 'string' && value.trim().length > 0) ||
        (isRecord(value) && Object.keys(value).length > 0);
      assert(valid, `Field "${field.label}" requires signature payload`);
    }

    if (field.type === 'photo') {
      const valid =
        typeof value === 'string' || Array.isArray(value) || isRecord(value);
      assert(valid, `Field "${field.label}" requires photo payload`);
      if (Array.isArray(value) && field.rules?.maxPhotos !== undefined) {
        assert(
          value.length <= field.rules.maxPhotos,
          `Field "${field.label}" allows max ${field.rules.maxPhotos} photos`,
        );
      }
    }

    if (field.type === 'attachment') {
      const valid =
        typeof value === 'string' || Array.isArray(value) || isRecord(value);
      assert(valid, `Field "${field.label}" requires attachment payload`);
      if (Array.isArray(value) && field.rules?.maxFiles !== undefined) {
        assert(
          value.length <= field.rules.maxFiles,
          `Field "${field.label}" allows max ${field.rules.maxFiles} files`,
        );
      }
    }

    if (field.type === 'timesheet') {
      assert(Array.isArray(value), `Field "${field.label}" must be an array`);
      for (const entry of value as unknown[]) {
        assert(
          isRecord(entry),
          `Field "${field.label}" contains an invalid timesheet entry`,
        );
        const record = entry as Record<string, unknown>;
        assert(
          typeof record.workerId === 'string' &&
            record.workerId.trim().length > 0,
          `Field "${field.label}" timesheet entries require workerId`,
        );
      }
    }
    if (field.type === 'resource_usage') {
      assert(
        isRecord(value),
        `Field "${field.label}" must contain equipment and materials`,
      );
      const record = value as Record<string, unknown>;
      assert(
        Array.isArray(record.equipment),
        `Field "${field.label}" equipment must be an array`,
      );
      assert(
        Array.isArray(record.materials),
        `Field "${field.label}" materials must be an array`,
      );
    }
  }
}

export function normalizeSubmissionData(
  data: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const payload = isRecord(data) ? { ...data } : {};
  for (const key of ['send_copy_to_client', 'sendCopyToClient']) {
    const value = payload[key];
    if (typeof value !== 'string') continue;
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === 'false') {
      payload[key] = normalized === 'true';
    }
  }
  const currentMeta = isRecord(payload._meta) ? payload._meta : {};
  payload._meta = {
    ...currentMeta,
    contractVersion: FORM_CONTRACT_VERSION,
    normalizedAt: new Date().toISOString(),
  };
  return payload;
}
