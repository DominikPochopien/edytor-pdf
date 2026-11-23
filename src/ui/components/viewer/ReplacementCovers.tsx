import { useMemo } from 'react';
import { pdfRectToDisplay } from '../../../application/use-cases';
import type { PageInfo } from '../../../domain/document';
import { COVER_PADDING, objectsOnPage, padRect } from '../../../domain/objects';
import { useEditorStore } from '../../store/editorStore';

/**
 * Hides the original text of replaced lines on screen (the page bitmap still contains it).
 * In the saved file the text is deleted, or covered the same way when it cannot be deleted.
 */
export function ReplacementCovers({
  page,
  zoom,
}: {
  readonly page: PageInfo;
  readonly zoom: number;
}) {
  const objects = useEditorStore((s) => s.snapshot.model.objects);
  const covers = useMemo(
    () =>
      objectsOnPage({ objects }, page.index).flatMap((object) =>
        object.kind === 'text' && object.replaces !== undefined
          ? object.replaces.rects.map((rect, i) => ({
              key: `${object.id}:${i}`,
              rect: pdfRectToDisplay(padRect(rect, COVER_PADDING), page),
              color: object.replaces?.background ?? '#ffffff',
            }))
          : [],
      ),
    [objects, page],
  );
  return (
    <>
      {covers.map(({ key, rect, color }) => (
        <div
          key={key}
          aria-hidden
          data-testid="replacement-cover"
          className="pointer-events-none absolute"
          style={{
            left: rect.x * zoom,
            top: rect.y * zoom,
            width: rect.width * zoom,
            height: rect.height * zoom,
            backgroundColor: color,
          }}
        />
      ))}
    </>
  );
}
