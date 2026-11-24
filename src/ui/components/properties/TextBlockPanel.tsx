import { useTranslation } from 'react-i18next';
import type { Mixed, TextBlock } from '../../../domain/text-blocks';
import { MIXED } from '../../../domain/text-blocks';
import { useEditorActions } from '../../hooks/useEditorActions';
import { NumberField } from '../common/NumberField';
import { Section } from './sections';

const SIZE_DIGITS = 1;

/**
 * Properties of a text block of the PDF. Shows the real state of its text ("—" where its
 * characters differ). Position works now; formatting of PDF text comes with the toolbar step.
 */
export function TextBlockPanel({ block }: { readonly block: TextBlock }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { frame, style } = block;
  const left = frame.center.x - frame.width / 2;
  const top = frame.center.y - frame.height / 2;
  const shown = (value: string | number | boolean | Mixed | null): string => {
    if (value === null || value === MIXED) {
      return t('textBlock.mixed');
    }
    if (typeof value === 'number') {
      return value.toFixed(SIZE_DIGITS);
    }
    if (typeof value === 'boolean') {
      return value ? t('textBlock.yes') : t('textBlock.no');
    }
    return typeof value === 'string' ? value : t('textBlock.mixed');
  };

  return (
    <>
      <Section title={t('properties.text')}>
        <dl
          className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm"
          data-testid="text-block-style"
        >
          <dt className="text-neutral-500">{t('properties.font')}</dt>
          <dd className="truncate" data-testid="text-block-font">
            {shown(style.font)}
          </dd>
          <dt className="text-neutral-500">{t('properties.fontSize')}</dt>
          <dd data-testid="text-block-size">{shown(style.fontSize)}</dd>
          <dt className="text-neutral-500">{t('properties.textColor')}</dt>
          <dd className="flex items-center gap-2">
            {typeof style.color === 'string' && (
              <span
                aria-hidden
                className="inline-block size-3 rounded-sm border border-neutral-400"
                style={{ background: style.color }}
              />
            )}
            {shown(style.color)}
          </dd>
          <dt className="text-neutral-500">{t('properties.bold')}</dt>
          <dd>{shown(style.bold)}</dd>
          <dt className="text-neutral-500">{t('properties.italic')}</dt>
          <dd>{shown(style.italic)}</dd>
        </dl>
        <p
          className="mt-2 text-xs text-neutral-600 dark:text-neutral-300"
          data-testid="text-block-source"
        >
          {t('textBlock.source', { font: shown(block.originalFont) })}
        </p>
        <p className="mt-1 text-xs text-neutral-500">{t('textBlock.formatLater')}</p>
      </Section>
      <Section title={t('properties.position')}>
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label={t('properties.x')}
            testId="prop-x"
            value={left}
            onCommit={(x) => {
              actions.moveBlockTo(block.id, { x: x + frame.width / 2, y: frame.center.y });
            }}
          />
          <NumberField
            label={t('properties.y')}
            testId="prop-y"
            value={top}
            onCommit={(y) => {
              actions.moveBlockTo(block.id, { x: frame.center.x, y: y + frame.height / 2 });
            }}
          />
        </div>
      </Section>
      <Section title={t('properties.size')}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
          <dt className="text-neutral-500">{t('properties.width')}</dt>
          <dd data-testid="text-block-width">{frame.width.toFixed(SIZE_DIGITS)}</dd>
          <dt className="text-neutral-500">{t('properties.rotation')}</dt>
          <dd>{frame.angle.toFixed(SIZE_DIGITS)}</dd>
        </dl>
      </Section>
      <p className="px-4 py-3 text-xs text-neutral-600 dark:text-neutral-300">
        {t('textBlock.hint')}
      </p>
    </>
  );
}
