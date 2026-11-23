import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { LineStyle } from '../../../domain/objects';

const STYLES: readonly { value: LineStyle; label: 'lineSolid' | 'lineDashed' | 'lineDotted' }[] = [
  { value: 'solid', label: 'lineSolid' },
  { value: 'dashed', label: 'lineDashed' },
  { value: 'dotted', label: 'lineDotted' },
];

export function LineStyleField({
  value,
  onChange,
}: {
  readonly value: LineStyle;
  readonly onChange: (style: LineStyle) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-neutral-600 dark:text-neutral-300">
        {t('properties.lineStyle')}
      </label>
      <select
        id={id}
        data-testid="prop-line-style"
        value={value}
        onChange={(event) => {
          const style = STYLES.find((s) => s.value === event.target.value);
          if (style !== undefined) {
            onChange(style.value);
          }
        }}
        className="h-8 rounded-md border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-600 dark:bg-neutral-900"
      >
        {STYLES.map((style) => (
          <option key={style.value} value={style.value}>
            {t(`properties.${style.label}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
