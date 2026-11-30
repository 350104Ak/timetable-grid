import React from 'react';
import type { ClassGroup } from '../types/timetable';
import { ALL_CLASS_OPTION_VALUE } from './periodClassRules';

interface PeriodClassSelectProps {
  value: string;
  classes: ClassGroup[];
  onChange: (nextValue: string) => void;
  ariaLabel?: string;
  className?: string;
}

export default function PeriodClassSelect({
  value,
  classes,
  onChange,
  ariaLabel = 'All Classes',
  className = 'field-select',
}: PeriodClassSelectProps): React.ReactElement {
  return (
    <select
      value={value || ALL_CLASS_OPTION_VALUE}
      onChange={(e) => onChange(e.target.value)}
      aria-label={ariaLabel}
      className={className}
      style={{ minWidth: 180 }}
    >
      <option value={ALL_CLASS_OPTION_VALUE}>All Classes &#9662;</option>
      {classes.map((cls) => (
        <option key={cls.id} value={cls.id}>
          {cls.name}
        </option>
      ))}
    </select>
  );
}
