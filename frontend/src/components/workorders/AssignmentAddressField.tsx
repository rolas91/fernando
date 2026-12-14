import { CrossStreetNavigation } from './CrossStreetNavigation';
import type { NavigationPoint } from '@/lib/navigationPoint';
import React from 'react';
import { DEFAULT_ASSIGNMENT_COUNTRY } from '@/lib/googlePlaceAddress';
import PlacesStructuredAddressField from '@/components/shared/PlacesStructuredAddressField';
import type { StructuredAddressFields } from '@/lib/structuredAddress';

export interface AssignmentAddressValue {
  navigationPoint?: NavigationPoint | null;
  assignmentAddress: string;
  latitude: number | null;
  longitude: number | null;
  assignmentCity: string;
  assignmentState: string;
  assignmentZipCode: string;
  assignmentCountry: string;
}

function toStructured(value: AssignmentAddressValue): StructuredAddressFields {
  return {
    addressLine: value.assignmentAddress,
    latitude: value.latitude,
    longitude: value.longitude,
    city: value.assignmentCity,
    state: value.assignmentState,
    zipCode: value.assignmentZipCode,
    country: value.assignmentCountry || DEFAULT_ASSIGNMENT_COUNTRY,
  };
}

function fromStructured(
  value: StructuredAddressFields,
): AssignmentAddressValue {
  return {
    assignmentAddress: value.addressLine,
    latitude: value.latitude,
    longitude: value.longitude,
    assignmentCity: value.city,
    assignmentState: value.state,
    assignmentZipCode: value.zipCode,
    assignmentCountry: value.country || DEFAULT_ASSIGNMENT_COUNTRY,
  };
}

interface AssignmentAddressFieldProps {
  id?: string;
  label?: string;
  value: AssignmentAddressValue;
  onChange: (next: AssignmentAddressValue) => void;
  disabled?: boolean;
  afterAddressField?: React.ReactNode;
}

export const AssignmentAddressField: React.FC<AssignmentAddressFieldProps> = ({
  id = 'assignment-address',
  label = 'Assignment Address',
  value,
  onChange,
  disabled,
  afterAddressField,
}) => {
  const point = value.navigationPoint;
  const group = React.useId();
  const intersection = !!point;
  const inputClass =
    'mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm font-normal disabled:bg-slate-50';
  const updateIntersection = (
    patch: Partial<AssignmentAddressValue>,
    crossStreet = point?.crossStreet ?? '',
  ) =>
    onChange({
      ...value,
      ...patch,
      latitude: null,
      longitude: null,
      navigationPoint: { crossStreet },
    });

  return (
    <div className="space-y-3">
      <fieldset disabled={disabled}>
        <legend className="mb-2 text-xs font-semibold text-slate-700">
          Location type
        </legend>
        <div className="flex flex-wrap gap-4">
          {['Street Address', 'Intersection'].map((option, index) => (
            <label
              key={option}
              className="flex items-center gap-2 text-sm font-medium text-slate-800"
            >
              <input
                type="radio"
                name={group}
                checked={intersection === (index === 1)}
                onChange={() => {
                  if (index === 1)
                    updateIntersection({
                      assignmentCountry: DEFAULT_ASSIGNMENT_COUNTRY,
                      assignmentZipCode: '',
                    });
                  else
                    onChange({
                      ...value,
                      navigationPoint: null,
                      latitude: null,
                      longitude: null,
                    });
                }}
              />
              {option}
            </label>
          ))}
        </div>
      </fieldset>
      {!point ? (
        <PlacesStructuredAddressField
          id={id}
          label={label}
          value={toStructured(value)}
          onChange={(next) =>
            onChange({ ...fromStructured(next), navigationPoint: null })
          }
          disabled={disabled}
          afterAddressField={afterAddressField}
        />
      ) : (
        <fieldset disabled={disabled} className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">{label}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['assignmentAddress', 'Street 1', 'Market St'],
                ['crossStreet', 'Cross Street', '5th St'],
                ['assignmentCity', 'City', 'San Francisco'],
                ['assignmentState', 'State', 'CA'],
              ] as const
            ).map(([field, title, placeholder]) => (
              <label
                key={field}
                className="text-xs font-semibold text-slate-700"
              >
                {title}
                <input
                  id={field === 'assignmentAddress' ? id : id + '-' + field}
                  className={inputClass}
                  placeholder={placeholder}
                  maxLength={field === 'crossStreet' ? 180 : undefined}
                  value={
                    field === 'crossStreet' ? point.crossStreet : value[field]
                  }
                  onChange={({ target }) =>
                    field === 'crossStreet'
                      ? updateIntersection({}, target.value)
                      : updateIntersection({
                          [field]: target.value,
                          assignmentZipCode: '',
                        })
                  }
                />
              </label>
            ))}
          </div>
          {afterAddressField}
          <CrossStreetNavigation
            key={JSON.stringify([
              value.assignmentAddress,
              point.crossStreet,
              value.assignmentCity,
              value.assignmentState,
            ])}
            address={value}
            disabled={disabled}
            onChange={(navigationPoint) =>
              onChange({ ...value, navigationPoint })
            }
          />
        </fieldset>
      )}
    </div>
  );
};
