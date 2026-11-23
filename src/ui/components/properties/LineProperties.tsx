import { useTranslation } from 'react-i18next';
import type { LineObject } from '../../../domain/objects';
import { useEditorActions } from '../../hooks/useEditorActions';
import { ArrangeSection, GeometrySection, Section } from './sections';
import { StrokeFillSections } from './StrokeFillSections';

export function LineProperties({ line }: { readonly line: LineObject }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  return (
    <>
      <StrokeFillSections
        lineOnly
        value={{ ...line, fill: null }}
        onChange={(patch) => {
          actions.restyle(line.id, patch);
        }}
      />
      <Section title={t('properties.arrow')}>
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={line.arrowStart}
              onChange={(event) => {
                actions.restyle(line.id, { arrowStart: event.target.checked });
              }}
            />
            {t('properties.arrowStart')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              data-testid="prop-arrow-end"
              checked={line.arrowEnd}
              onChange={(event) => {
                actions.restyle(line.id, { arrowEnd: event.target.checked });
              }}
            />
            {t('properties.arrowEnd')}
          </label>
        </div>
      </Section>
      <GeometrySection object={line} />
      <ArrangeSection />
    </>
  );
}
