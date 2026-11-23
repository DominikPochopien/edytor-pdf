import { useEffect, useState } from 'react';
import type { DocumentId, PageLink, TextLine } from '../../domain/document';
import type { EditableBlock } from '../../domain/objects';
import { logDev } from '../app/devLog';
import { useServices } from '../app/services';

const EMPTY_LINES: readonly TextLine[] = [];
const EMPTY_LINKS: readonly PageLink[] = [];

/** Text lines of a page for the selectable text layer (loaded lazily, when the page is visible). */
export function useTextLines(documentId: DocumentId, pageIndex: number): readonly TextLine[] {
  const { text } = useServices();
  const [lines, setLines] = useState<readonly TextLine[]>(EMPTY_LINES);
  useEffect(() => {
    let active = true;
    text.getTextLines(documentId, pageIndex).then(
      (result) => {
        if (active) {
          setLines(result);
        }
      },
      (error: unknown) => {
        logDev('Cannot read text layer', error);
      },
    );
    return () => {
      active = false;
    };
  }, [text, documentId, pageIndex]);
  return lines;
}

export function usePageLinks(documentId: DocumentId, pageIndex: number): readonly PageLink[] {
  const { text } = useServices();
  const [links, setLinks] = useState<readonly PageLink[]>(EMPTY_LINKS);
  useEffect(() => {
    let active = true;
    text.getLinks(documentId, pageIndex).then(
      (result) => {
        if (active) {
          setLinks(result);
        }
      },
      (error: unknown) => {
        logDev('Cannot read links', error);
      },
    );
    return () => {
      active = false;
    };
  }, [text, documentId, pageIndex]);
  return links;
}

const EMPTY_BLOCKS: readonly EditableBlock[] = [];

/** Paragraphs of the PDF's own text that the "edit text" tool can replace (only when enabled). */
export function useEditableText(
  documentId: DocumentId,
  pageIndex: number,
  enabled: boolean,
): readonly EditableBlock[] | null {
  const { textEditing } = useServices();
  const [blocks, setBlocks] = useState<readonly EditableBlock[] | null>(null);
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let active = true;
    textEditing.getEditableText(documentId, pageIndex).then(
      (result) => {
        if (active) {
          setBlocks(result);
        }
      },
      (error: unknown) => {
        logDev('Cannot read editable text', error);
        if (active) {
          setBlocks(EMPTY_BLOCKS);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [textEditing, documentId, pageIndex, enabled]);
  return enabled ? blocks : null;
}
