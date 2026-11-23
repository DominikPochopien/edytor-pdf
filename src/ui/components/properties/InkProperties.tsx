import { useTranslation } from 'react-i18next';
import type { HexColor } from '../../../domain/objects';
import { NumberField } from '../common/NumberField';
import { ColorRow, Section } from './sections';

const PERCENT = 100;
const MAX_INK_WIDTH = 60;

export interface InkStyleValue {
  readonly color: HexColor;
  readonly width: number;
  readonly opacity: number;
}

/** Colour, width and opacity of a drawing, or of the pen/highlighter tool. */
export function InkStyleSection({
  value,
  onChange,
}: {
  readonly value: InkStyleValue;
  readonly onChange: (patch: Partial<InkStyleValue>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Section title={t('properties.inkColor')}>
      <ColorRow
        label={t('properties.inkColor')}
        value={value.color}
        fallback="#000000"
        testId="prop-ink-color"
        onChange={(color) => {
          onChange({ color: color ?? '#000000' });
        }}
      />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <NumberField
          label={t('properties.inkWidth')}
          testId="prop-ink-width"
          value={value.width}
          min={0.25}
          max={MAX_INK_WIDTH}
          step={0.5}
          onCommit={(width) => {
            onChange({ width });
          }}
        />
        <NumberField
          label={t('properties.opacity')}
          testId="prop-opacity"
          value={value.opacity * PERCENT}
          min={0}
          max={PERCENT}
          onCommit={(percent) => {
            onChange({ opacity: percent / PERCENT });
          }}
        />
      </div>
    </Section>
  );
}
