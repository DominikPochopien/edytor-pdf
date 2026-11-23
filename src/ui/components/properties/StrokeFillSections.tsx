import { useTranslation } from 'react-i18next';
import type { HexColor, LineStyle } from '../../../domain/objects';
import { NumberField } from '../common/NumberField';
import { LineStyleField } from './LineStyleField';
import { ColorRow, Section } from './sections';

const PERCENT = 100;
const MAX_STROKE_WIDTH = 72;
const MIN_LINE_WIDTH = 0.25;
const DEFAULT_FILL: HexColor = '#fde68a';
const DEFAULT_STROKE: HexColor = '#dc2626';

export interface StrokeFillValue {
  readonly stroke: HexColor | null;
  readonly fill: HexColor | null;
  readonly strokeWidth: number;
  readonly lineStyle: LineStyle;
  readonly opacity: number;
}

interface StrokeFillProps {
  readonly value: StrokeFillValue;
  readonly onChange: (patch: Partial<StrokeFillValue>) => void;
  /** Lines must always have a colour and have no fill. */
  readonly lineOnly?: boolean;
}

/** Outline, line style, fill and opacity – shared by shapes, polygons, lines and tool settings. */
export function StrokeFillSections({ value, onChange, lineOnly = false }: StrokeFillProps) {
  const { t } = useTranslation();
  return (
    <>
      <Section title={t('properties.stroke')}>
        <ColorRow
          label={t('properties.strokeColor')}
          {...(lineOnly ? {} : { noneLabel: t('properties.noStroke') })}
          value={value.stroke}
          fallback={DEFAULT_STROKE}
          testId="prop-stroke"
          onChange={(stroke) => {
            onChange({ stroke: lineOnly ? (stroke ?? DEFAULT_STROKE) : stroke });
          }}
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <NumberField
            label={t('properties.strokeWidth')}
            testId="prop-stroke-width"
            value={value.strokeWidth}
            min={lineOnly ? MIN_LINE_WIDTH : 0}
            max={MAX_STROKE_WIDTH}
            step={0.5}
            onCommit={(strokeWidth) => {
              onChange({ strokeWidth });
            }}
          />
          <LineStyleField
            value={value.lineStyle}
            onChange={(lineStyle) => {
              onChange({ lineStyle });
            }}
          />
        </div>
      </Section>
      <Section title={lineOnly ? t('properties.opacity') : t('properties.fill')}>
        {!lineOnly && (
          <ColorRow
            label={t('properties.fillColor')}
            noneLabel={t('properties.noFill')}
            value={value.fill}
            fallback={DEFAULT_FILL}
            testId="prop-fill"
            onChange={(fill) => {
              onChange({ fill });
            }}
          />
        )}
        <div className="mt-2">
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
    </>
  );
}
