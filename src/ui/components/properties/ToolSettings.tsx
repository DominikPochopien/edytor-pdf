import { useTranslation } from 'react-i18next';
import type { EditorTool } from '../../../application/ports';
import { useEditorStore } from '../../store/editorStore';
import { TextEditPanel } from './TextEditPanel';
import { InkStyleSection } from './InkProperties';
import { StrokeFillSections } from './StrokeFillSections';

const SHAPE_TOOLS: readonly EditorTool[] = ['rectangle', 'ellipse', 'line', 'arrow', 'polygon'];

function hintKey(
  tool: EditorTool,
): 'penHint' | 'highlighterHint' | 'eraserHint' | 'polygonHint' | 'shiftHint' | null {
  switch (tool) {
    case 'pen':
      return 'penHint';
    case 'highlighter':
      return 'highlighterHint';
    case 'eraser':
      return 'eraserHint';
    case 'polygon':
      return 'polygonHint';
    case 'edit-text':
      return null;
    case 'rectangle':
    case 'ellipse':
    case 'line':
    case 'arrow':
      return 'shiftHint';
    case 'select':
    case 'text':
    case 'eyedropper':
    case 'whiteout':
      return null;
  }
}

/** Shown in the properties panel while a drawing tool is active and nothing is selected. */
export function ToolSettings({ tool }: { readonly tool: EditorTool }) {
  const { t } = useTranslation();
  const styles = useEditorStore((s) => s.toolStyles);
  const setToolStyle = useEditorStore((s) => s.setToolStyle);
  const hint = hintKey(tool);
  const isLine = tool === 'line' || tool === 'arrow';

  return (
    <div data-testid="tool-settings">
      {hint !== null && (
        <p className="px-4 pt-3 text-xs text-neutral-600 dark:text-neutral-300">
          {t(`properties.${hint}`)}
        </p>
      )}
      {tool === 'edit-text' && <TextEditPanel />}
      {(tool === 'pen' || tool === 'highlighter') && (
        <InkStyleSection
          value={styles[tool]}
          onChange={(patch) => {
            setToolStyle(tool, patch);
          }}
        />
      )}
      {SHAPE_TOOLS.includes(tool) && (
        <StrokeFillSections
          lineOnly={isLine}
          value={isLine ? { ...styles.shape, fill: null } : styles.shape}
          onChange={(patch) => {
            setToolStyle('shape', patch);
          }}
        />
      )}
    </div>
  );
}
