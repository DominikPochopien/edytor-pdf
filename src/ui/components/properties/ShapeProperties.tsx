import type { PolygonObject, ShapeObject } from '../../../domain/objects';
import { useEditorActions } from '../../hooks/useEditorActions';
import { ArrangeSection, GeometrySection } from './sections';
import { StrokeFillSections } from './StrokeFillSections';

/** Rectangles, ellipses and polygons. */
export function ShapeProperties({ shape }: { readonly shape: ShapeObject | PolygonObject }) {
  const actions = useEditorActions();
  return (
    <>
      <GeometrySection object={shape} />
      <StrokeFillSections
        value={shape}
        onChange={(patch) => {
          actions.restyle(shape.id, patch);
        }}
      />
      <ArrangeSection />
    </>
  );
}
