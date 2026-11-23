import { useTranslation } from 'react-i18next';
import type { EditorTool } from '../../../application/ports';
import type { EditTextScope } from '../../store/editorStore';
import { useEditorStore } from '../../store/editorStore';
import { Section } from './sections';
import { InkStyleSection } from './InkProperties';
import { StrokeFillSections } from './StrokeFillSections';

const SCOPES: readonly EditTextScope[] = ['line', 'paragraph'];
const SCOPE_LABELS = {
  line: 'properties.scopeLine',
  paragraph: 'properties.scopeParagraph',
} as const;

const SHAPE_TOOLS: readonly EditorTool[] = ['rectangle', 'ellipse', 'line', 'arrow', 'polygon'];

function hintKey(
  tool: EditorTool,
):
  | 'penHint'
  | 'highlighterHint'
  | 'eraserHint'
  | 'polygonHint'
  | 'shiftHint'
  | 'editTextHint'
  | null {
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
      return 'editTextHint';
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
  const scope = useEditorStore((s) => s.editTextScope);
  const setScope = useEditorStore((s) => s.setEditTextScope);
  const hint = hintKey(tool);
  const isLine = tool === 'line' || tool === 'arrow';

  return (
    <div data-testid="tool-settings">
      {hint !== null && (
        <p className="px-4 pt-3 text-xs text-neutral-600 dark:text-neutral-300">
          {t(`properties.${hint}`)}
        </p>
      )}
      {tool === 'edit-text' && (
        <Section title={t('properties.editTextScope')}>
          <div
            role="radiogroup"
            aria-label={t('properties.editTextScope')}
            className="flex gap-1"
            data-testid="edit-text-scope"
          >
            {SCOPES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={scope === value}
                data-testid={`edit-text-scope-${value}`}
                onClick={() => {
                  setScope(value);
                }}
                className="h-8 flex-1 rounded-md border border-neutral-300 text-sm aria-checked:border-accent-600 aria-checked:bg-accent-100 aria-checked:text-accent-700 dark:border-neutral-600 dark:aria-checked:bg-accent-700/40 dark:aria-checked:text-white"
              >
                {t(SCOPE_LABELS[value])}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-neutral-600 dark:text-neutral-300">
            {t('properties.editTextNote')}
          </p>
        </Section>
      )}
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
