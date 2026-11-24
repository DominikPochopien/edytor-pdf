import { useTranslation } from 'react-i18next';
import type { EditorTool } from '../../../application/ports';
import type { EditObject } from '../../../domain/objects';
import { findObject } from '../../../domain/objects';
import { useMemo } from 'react';
import { isPdfBlockId } from '../../../domain/text-blocks';
import { useServices } from '../../app/services';
import { useEditorActions } from '../../hooks/useEditorActions';
import { useEditorStore } from '../../store/editorStore';
import { usePageTextStore } from '../../store/pageTextStore';
import { useViewerStore } from '../../store/viewerStore';
import { TextBlockPanel } from './TextBlockPanel';
import { InkStyleSection } from './InkProperties';
import { LineProperties } from './LineProperties';
import { ArrangeSection, GeometrySection } from './sections';
import { ShapeProperties } from './ShapeProperties';
import { TextProperties } from './TextProperties';
import { ToolSettings } from './ToolSettings';
import { WhiteoutProperties } from './WhiteoutProperties';

type TitleKey =
  | 'properties.shape'
  | 'properties.ellipse'
  | 'properties.text'
  | 'properties.whiteout'
  | 'properties.line'
  | 'properties.arrow'
  | 'properties.polygon'
  | 'properties.ink'
  | 'properties.highlight';

function titleKey(object: EditObject): TitleKey {
  switch (object.kind) {
    case 'shape':
      return object.shape === 'ellipse' ? 'properties.ellipse' : 'properties.shape';
    case 'text':
      return 'properties.text';
    case 'whiteout':
      return 'properties.whiteout';
    case 'line':
      return object.arrowStart || object.arrowEnd ? 'properties.arrow' : 'properties.line';
    case 'polygon':
      return 'properties.polygon';
    case 'ink':
      return object.highlighter ? 'properties.highlight' : 'properties.ink';
  }
}

const TOOLS_WITH_SETTINGS: readonly EditorTool[] = [
  'edit-text',
  'pen',
  'highlighter',
  'eraser',
  'rectangle',
  'ellipse',
  'line',
  'arrow',
  'polygon',
];

function ObjectProperties({ object }: { readonly object: EditObject }) {
  const actions = useEditorActions();
  switch (object.kind) {
    case 'shape':
    case 'polygon':
      return <ShapeProperties shape={object} />;
    case 'text':
      return <TextProperties text={object} />;
    case 'whiteout':
      return <WhiteoutProperties whiteout={object} />;
    case 'line':
      return <LineProperties line={object} />;
    case 'ink':
      return (
        <>
          <InkStyleSection
            value={object}
            onChange={(patch) => {
              actions.restyle(object.id, patch);
            }}
          />
          <GeometrySection object={object} />
          <ArrangeSection />
        </>
      );
  }
}

/** Right-hand panel: properties of the selected object, or settings of the active tool. */
export function PropertiesPanel() {
  const { t } = useTranslation();
  const selection = useEditorStore((s) => s.selection);
  const model = useEditorStore((s) => s.snapshot.model);
  const tool = useEditorStore((s) => s.tool);
  const { textBlocks } = useServices();
  const views = usePageTextStore((s) => s.views);
  const pages = useViewerStore((s) => s.document?.info.pages);
  const several = selection.length > 1;
  const first = several ? undefined : selection[0];
  const selected = first === undefined ? undefined : findObject(model, first);
  const pdfBlock = useMemo(() => {
    if (first === undefined || !isPdfBlockId(first)) {
      return null;
    }
    const adapters = textBlocks({ model, views, pages: (index) => pages?.[index] });
    return adapters.find((a) => a.owns(first))?.block(first) ?? null;
  }, [first, textBlocks, model, views, pages]);
  const nothing = selected === undefined && pdfBlock === null && !several;
  const showToolSettings = TOOLS_WITH_SETTINGS.includes(tool) && nothing;

  return (
    <aside
      aria-label={t('properties.title')}
      data-testid="properties-panel"
      className="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900"
    >
      <h2 className="border-b border-neutral-200 px-4 py-2.5 text-sm font-semibold dark:border-neutral-700">
        {selected !== undefined
          ? t(titleKey(selected))
          : pdfBlock !== null
            ? t('textBlock.title')
            : several
              ? t('textBlock.selection')
              : showToolSettings
                ? t('properties.toolSettings')
                : t('properties.title')}
      </h2>
      {showToolSettings && <ToolSettings tool={tool} />}
      {selected !== undefined && <ObjectProperties key={selected.id} object={selected} />}
      {pdfBlock !== null && <TextBlockPanel key={pdfBlock.id} block={pdfBlock} />}
      {several && (
        <div className="space-y-2 p-4 text-sm" data-testid="selection-summary">
          <p>{t('textBlock.selectionCount', { count: selection.length })}</p>
          <p className="text-xs text-neutral-600 dark:text-neutral-300">
            {t('textBlock.selectionHint')}
          </p>
        </div>
      )}
      {nothing && !showToolSettings && (
        <div className="space-y-3 p-4 text-sm text-neutral-600 dark:text-neutral-300">
          <p>{t('properties.empty')}</p>
          <p className="text-xs">{t('properties.hint')}</p>
        </div>
      )}
    </aside>
  );
}
