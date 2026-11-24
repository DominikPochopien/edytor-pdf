import { useTranslation } from 'react-i18next';
import type { ScriptChoice } from '../../../domain/pdf-text';
import { selectionRange, useTextEditor } from '../../hooks/useTextEditor';
import { useEditorStore } from '../../store/editorStore';
import { usePageTextStore } from '../../store/pageTextStore';
import { focusTextInput } from '../viewer/textInputFocus';
import { Section } from './sections';

/** Symbols that can be inserted at the caret (they take the style of the text around). */
const SYMBOLS = [
  '√',
  '∛',
  '±',
  '≤',
  '≥',
  '≠',
  '·',
  '×',
  '÷',
  'π',
  '∞',
  '∈',
  '∪',
  '∩',
  'α',
  'β',
  'γ',
  'Δ',
  '°',
];

const SCRIPTS: readonly {
  value: Exclude<ScriptChoice, 'auto' | 'baseline'>;
  label: string;
  key: 'superscript' | 'subscript';
}[] = [
  { value: 'superscript', label: 'x²', key: 'superscript' },
  { value: 'subscript', label: 'x₂', key: 'subscript' },
];

const button =
  'inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-neutral-300 px-2 text-sm hover:bg-neutral-100 aria-pressed:border-accent-600 aria-pressed:bg-accent-100 aria-pressed:text-accent-700 dark:border-neutral-600 dark:hover:bg-neutral-700 dark:aria-pressed:bg-accent-700/40 dark:aria-pressed:text-white';

/** Panel of the "edit text" tool: font at the caret, scripts, symbols and notices. */
export function TextEditPanel() {
  const { t } = useTranslation();
  const editing = useEditorStore((s) => s.textEditing);
  const script = useEditorStore((s) => s.textScript);
  const view = usePageTextStore((s) => (editing === null ? undefined : s.views[editing.pageIndex]));
  const outcome = usePageTextStore((s) => s.outcome);
  const editor = useTextEditor();

  if (editing === null || view === undefined) {
    return (
      <div
        className="space-y-2 p-4 text-xs text-neutral-600 dark:text-neutral-300"
        data-testid="text-edit-panel"
      >
        <p>{t('editText.hint')}</p>
        <p>{t('editText.hintKeys')}</p>
      </div>
    );
  }
  const line = view.lines[editing.caret.line];
  const near = line?.units[Math.max(0, editing.caret.unit - 1)] ?? line?.units[editing.caret.unit];
  const hasSelection = !selectionRange(editing, view).empty;
  const lastFallback =
    outcome?.pageIndex === editing.pageIndex && outcome.outcome.ok
      ? outcome.outcome.fallbackText
      : '';
  const failed = outcome?.pageIndex === editing.pageIndex && !outcome.outcome.ok;

  return (
    <div data-testid="text-edit-panel">
      <Section title={t('editText.font')}>
        <p className="text-sm" data-testid="text-edit-font">
          {near?.font === '' || near === undefined ? '—' : near.font}
        </p>
        {near?.fallback === true && (
          <p
            className="mt-1 text-xs text-sky-800 dark:text-sky-200"
            data-testid="text-edit-fallback-here"
          >
            {t('editText.fallbackHere')}
          </p>
        )}
      </Section>
      <Section title={t('editText.scripts')}>
        <div className="flex gap-1" role="group" aria-label={t('editText.scripts')}>
          {SCRIPTS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={button}
              aria-pressed={script === item.value}
              title={t(`editText.${item.key}`)}
              aria-label={t(`editText.${item.key}`)}
              data-testid={`text-script-${item.value}`}
              onClick={() => {
                const next = script === item.value ? 'auto' : item.value;
                void editor.setScript(hasSelection && next === 'auto' ? 'baseline' : next);
                focusTextInput();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
          {t('editText.scriptsHint')}
        </p>
      </Section>
      <Section title={t('editText.symbols')}>
        <div className="flex flex-wrap gap-1" data-testid="text-symbols">
          {SYMBOLS.map((symbol) => (
            <button
              key={symbol}
              type="button"
              className={button}
              aria-label={t('editText.insertSymbol', { symbol })}
              onClick={() => {
                void editor.insert(symbol);
                focusTextInput();
              }}
            >
              {symbol}
            </button>
          ))}
        </div>
      </Section>
      {lastFallback !== '' && (
        <p
          className="mx-4 mt-3 rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-sky-900 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100"
          data-testid="text-edit-fallback"
        >
          {t('editText.fallback', { letters: lastFallback })}
        </p>
      )}
      {failed && (
        <p
          className="mx-4 mt-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
          data-testid="text-edit-failed"
        >
          {t('editText.failed')}
        </p>
      )}
    </div>
  );
}
