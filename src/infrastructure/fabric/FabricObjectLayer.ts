import { item } from '../../domain/arrays';
import type { FabricObject, TPointerEvent, TPointerEventInfo } from 'fabric';
import { Canvas, cache, Path, Point, Rect, Textbox } from 'fabric';
import type {
  DrawingTool,
  EditorTool,
  LayerFonts,
  LayerObject,
  ObjectLayer,
  ObjectLayerCallbacks,
  ObjectLayerFactory,
  ToolStyles,
} from '../../application/ports';
import {
  DEFAULT_HIGHLIGHTER_STYLE,
  DEFAULT_PEN_STYLE,
  DEFAULT_SHAPE_STYLE,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TEXT_WIDTH,
} from '../../application/use-cases';
import type { Point as PlainPoint } from '../../domain/geometry';
import { computeSnap, snapAngle45 } from '../../domain/geometry';
import type { DisplayFrame, ObjectId, TextStyle } from '../../domain/objects';
import {
  arrowHead,
  distanceToPolyline,
  localToDisplay,
  pressureWidth,
  strokeOutline,
} from '../../domain/objects';
import {
  createItem,
  geometryKey,
  HANDLE_SIZE,
  newTextbox,
  SELECTION_COLOR,
  updateItem,
} from './fabricItems';
import { textboxOptions } from './textboxOptions';

/** Extra margin (in CSS pixels) around the selected object that still counts as "over it". */
const HIT_MARGIN = HANDLE_SIZE;
const PREVIEW_DASH_LENGTH = 6;
const PREVIEW_GAP_LENGTH = 4;
const PREVIEW_DASH = [PREVIEW_DASH_LENGTH, PREVIEW_GAP_LENGTH];
/** Snap distance and polygon closing distance, in CSS pixels. */
const SNAP_PIXELS = 6;
const CLOSE_POLYGON_PIXELS = 8;
const DUPLICATE_POINT_PIXELS = 2;
/** Eraser radius in CSS pixels. */
const ERASER_PIXELS = 8;
const ERASED_OPACITY = 0.25;
const GUIDE_COLOR = '#e11d48';
const MIN_POLYGON_POINTS = 3;

type Gesture =
  | {
      readonly kind: 'box';
      readonly tool: DrawingTool;
      readonly start: Point;
      readonly preview: Rect;
    }
  | {
      readonly kind: 'line';
      readonly tool: 'line' | 'arrow';
      readonly start: Point;
      preview: Path | null;
    }
  | {
      readonly kind: 'freehand';
      readonly tool: 'pen' | 'highlighter';
      readonly points: PlainPoint[];
      readonly pressures: number[];
      readonly pen: boolean;
      preview: Path | null;
    }
  | { readonly kind: 'erase'; readonly erased: Set<ObjectId> };

interface Polygon {
  readonly points: PlainPoint[];
  preview: Path | null;
}

/** Frame of a Fabric object in display space (Fabric scene units are display points). */
function frameOf(target: FabricObject): DisplayFrame {
  const center = target.getCenterPoint();
  return {
    center: { x: center.x, y: center.y },
    width: Math.abs(target.width * target.scaleX),
    height: Math.abs(target.height * target.scaleY),
    angle: target.angle,
  };
}

function svgPolyline(points: readonly PlainPoint[], closed: boolean): string {
  const body = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  return closed ? `${body} Z` : body;
}

function previewPath(d: string, options: Record<string, unknown>): Path {
  return new Path(d, { selectable: false, evented: false, objectCaching: false, ...options });
}

function isPenEvent(event: TPointerEvent): boolean {
  return (
    typeof PointerEvent !== 'undefined' &&
    event instanceof PointerEvent &&
    event.pointerType === 'pen'
  );
}

/** Tools in which clicking a text box starts editing it. */
const TEXT_TOOLS: ReadonlySet<EditorTool> = new Set<EditorTool>(['text', 'edit-text']);

/** Fabric.js implementation of the editing layer over one page. */
export class FabricObjectLayer implements ObjectLayer {
  private readonly element: HTMLCanvasElement;
  private readonly canvas: Canvas;
  private readonly items = new Map<ObjectId, FabricObject>();
  private readonly keys = new Map<ObjectId, string>();
  private readonly layerObjects = new Map<ObjectId, LayerObject>();
  private readonly ids = new WeakMap<FabricObject, ObjectId>();
  private readonly measuredFamilies = new Set<string>();
  private readonly guides: Path[] = [];
  private pageSize = { width: 0, height: 0 };
  private tool: EditorTool = 'select';
  private syncingSelection = false;
  private gesture: Gesture | null = null;
  private polygon: Polygon | null = null;
  /** A text box being typed with the text tool; it becomes an object when editing ends. */
  private pendingText: Textbox | null = null;
  /** Text object that should start editing as soon as it is shown (see startEditing). */
  private editRequest: ObjectId | null = null;
  private textDefaults: { style: TextStyle; width: number } = {
    style: DEFAULT_TEXT_STYLE,
    width: DEFAULT_TEXT_WIDTH,
  };
  private styles: ToolStyles = {
    pen: DEFAULT_PEN_STYLE,
    highlighter: DEFAULT_HIGHLIGHTER_STYLE,
    shape: DEFAULT_SHAPE_STYLE,
  };

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (event.target !== this.canvas.upperCanvasEl) {
      this.finishTextEditing();
    }
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.polygon === null) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      this.finishPolygon();
    } else if (event.key === 'Escape') {
      this.cancelPolygon();
    }
  };

  constructor(
    host: HTMLElement,
    private readonly callbacks: ObjectLayerCallbacks,
    private readonly fonts: LayerFonts,
  ) {
    this.element = document.createElement('canvas');
    host.append(this.element);
    this.canvas = new Canvas(this.element, {
      selection: false,
      preserveObjectStacking: true,
      uniformScaling: false,
      enableRetinaScaling: true,
    });
    this.listen();
    document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    document.addEventListener('keydown', this.onKeyDown);
  }

  setSize(width: number, height: number, zoom: number): void {
    this.pageSize = { width, height };
    this.canvas.setDimensions({ width: width * zoom, height: height * zoom });
    this.canvas.setZoom(zoom);
    this.canvas.requestRenderAll();
  }

  setObjects(objects: readonly LayerObject[]): void {
    const wanted = new Set(objects.map(({ object }) => object.id));
    for (const [id, item] of this.items) {
      if (!wanted.has(id)) {
        this.removeItem(id, item);
      }
    }
    const active = this.canvas.getActiveObject();
    objects.forEach((layerObject, index) => {
      const { id } = layerObject.object;
      this.layerObjects.set(id, layerObject);
      const key = geometryKey(layerObject.object);
      let item = this.items.get(id);
      if (item !== undefined && this.keys.get(id) !== key) {
        // New geometry or style: replace the Fabric object, keeping the selection.
        const wasActive = item === active;
        this.syncingSelection = true;
        this.removeItem(id, item);
        this.syncingSelection = false;
        item = this.addItem(layerObject, key);
        if (wasActive) {
          this.select(item);
        }
      }
      item ??= this.addItem(layerObject, key);
      if (layerObject.object.kind === 'text') {
        this.forgetFallbackMeasurements(
          textboxOptions(layerObject.object.style, 1, this.fonts).fontFamily,
        );
      }
      updateItem(item, layerObject, this.fonts);
      this.canvas.moveObjectTo(item, index);
    });
    this.applyTool();
    this.startRequestedEditing();
    this.canvas.requestRenderAll();
  }

  startEditing(id: ObjectId): void {
    this.editRequest = id;
    this.startRequestedEditing();
  }

  setSelection(ids: readonly ObjectId[]): void {
    const target = ids.length === 0 ? undefined : this.items.get(ids[0] ?? '');
    const active = this.canvas.getActiveObject();
    if (
      active === target ||
      (target === undefined && this.pendingText !== null && active === this.pendingText)
    ) {
      return;
    }
    if (target === undefined) {
      this.syncingSelection = true;
      this.canvas.discardActiveObject();
      this.syncingSelection = false;
    } else {
      this.select(target);
    }
    this.canvas.requestRenderAll();
  }

  setTool(tool: EditorTool): void {
    if (tool !== this.tool) {
      this.finishTextEditing();
      this.cancelPolygon();
    }
    this.tool = tool;
    if (!TEXT_TOOLS.has(tool) && tool !== 'select') {
      this.setSelection([]);
    }
    this.applyTool();
  }

  setTextDefaults(style: TextStyle, width: number): void {
    this.textDefaults = { style, width };
  }

  setToolStyles(styles: ToolStyles): void {
    this.styles = styles;
  }

  hitTest(clientX: number, clientY: number): boolean {
    if (this.isEditingText() || this.polygon !== null) {
      return true;
    }
    const bounds = this.canvas.upperCanvasEl.getBoundingClientRect();
    const viewport = new Point(clientX - bounds.left, clientY - bounds.top);
    const zoom = this.canvas.getZoom();
    const scene = new Point(viewport.x / zoom, viewport.y / zoom);
    const active = this.canvas.getActiveObject();
    if (active !== undefined) {
      const box = active.getBoundingRect();
      const inBox =
        viewport.x >= box.left * zoom - HIT_MARGIN &&
        viewport.x <= (box.left + box.width) * zoom + HIT_MARGIN &&
        viewport.y >= box.top * zoom - HIT_MARGIN &&
        viewport.y <= (box.top + box.height) * zoom + HIT_MARGIN;
      if (inBox) {
        return true;
      }
    }
    return [...this.items.values()].some((item) => item.containsPoint(scene));
  }

  dispose(): void {
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
    document.removeEventListener('keydown', this.onKeyDown);
    this.items.clear();
    void this.canvas.dispose().then(() => {
      this.element.remove();
    });
  }

  private addItem(layerObject: LayerObject, key: string): FabricObject {
    const item = createItem(layerObject);
    this.ids.set(item, layerObject.object.id);
    this.items.set(layerObject.object.id, item);
    this.keys.set(layerObject.object.id, key);
    this.canvas.add(item);
    return item;
  }

  private removeItem(id: ObjectId, item: FabricObject): void {
    this.canvas.remove(item);
    this.items.delete(id);
    this.keys.delete(id);
    this.layerObjects.delete(id);
  }

  private select(item: FabricObject): void {
    this.syncingSelection = true;
    try {
      this.canvas.setActiveObject(item);
    } finally {
      this.syncingSelection = false;
    }
  }

  /** Fabric caches glyph widths per family; drop anything measured before the font was loaded. */
  private forgetFallbackMeasurements(fontFamily: string): void {
    if (!this.measuredFamilies.has(fontFamily)) {
      this.measuredFamilies.add(fontFamily);
      cache.clearFontCache(fontFamily);
    }
  }

  private applyTool(): void {
    const selecting = this.tool === 'select';
    for (const item of this.items.values()) {
      const interactive = selecting || (TEXT_TOOLS.has(this.tool) && item instanceof Textbox);
      item.selectable = interactive;
      item.evented = interactive;
    }
    const cursor =
      selecting || this.tool === 'edit-text'
        ? 'default'
        : this.tool === 'text'
          ? 'text'
          : 'crosshair';
    this.canvas.defaultCursor = cursor;
    this.canvas.hoverCursor = selecting ? 'move' : this.tool === 'edit-text' ? 'text' : cursor;
  }

  private startRequestedEditing(): void {
    const item = this.editRequest === null ? undefined : this.items.get(this.editRequest);
    if (!(item instanceof Textbox)) {
      return;
    }
    this.editRequest = null;
    this.select(item);
    item.enterEditing();
    // The cursor goes to the end of the text.
    item.selectionStart = item.text.length;
    item.selectionEnd = item.text.length;
    // Fabric reads the cursor back from its hidden textarea, so that one must move too.
    item._updateTextarea();
    item.hiddenTextarea?.focus();
    this.canvas.requestRenderAll();
  }

  private isEditingText(): boolean {
    if (this.pendingText !== null) {
      return true;
    }
    return [...this.items.values()].some((item) => item instanceof Textbox && item.isEditing);
  }

  private finishTextEditing(): void {
    if (this.pendingText?.isEditing === true) {
      this.pendingText.exitEditing();
    }
    for (const item of this.items.values()) {
      if (item instanceof Textbox && item.isEditing) {
        item.exitEditing();
      }
    }
  }

  private listen(): void {
    this.canvas.on('object:modified', ({ target, action }) => {
      this.clearGuides();
      const id = this.ids.get(target);
      // Fabric also reports the end of text editing as "modified"; that is handled separately.
      if (id === undefined || (target instanceof Textbox && action === undefined)) {
        return;
      }
      const frame = frameOf(target);
      if (target instanceof Textbox) {
        target.set({ width: frame.width, scaleX: 1, scaleY: 1 });
        target.setCoords();
      }
      this.callbacks.onTransform(id, frame, action === 'drag' ? 'move' : 'transform');
    });
    this.canvas.on('object:moving', ({ target }) => {
      this.snap(target);
    });
    this.canvas.on('mouse:up', () => {
      this.clearGuides();
    });
    this.canvas.on('text:editing:exited', ({ target }) => {
      this.onEditingExited(target);
    });
    const onSelection = (): void => {
      if (this.syncingSelection) {
        return;
      }
      const active = this.canvas.getActiveObject();
      const id = active === undefined ? undefined : this.ids.get(active);
      this.callbacks.onSelect(id === undefined ? [] : [id]);
    };
    this.canvas.on('selection:created', onSelection);
    this.canvas.on('selection:updated', onSelection);
    this.canvas.on('selection:cleared', onSelection);

    this.canvas.on('mouse:down', (event) => {
      this.onPointerDown(event);
    });
    this.canvas.on('mouse:move', (event) => {
      this.onPointerMove(event);
    });
    this.canvas.on('mouse:up', (event) => {
      this.onPointerUp(event);
    });
    this.canvas.on('mouse:dblclick', () => {
      if (this.polygon !== null) {
        this.finishPolygon();
      }
    });
  }

  /** Alignment guides: edges and centres snap to the page and to other objects. */
  private snap(target: FabricObject): void {
    const zoom = this.canvas.getZoom();
    target.setCoords();
    const box = target.getBoundingRect();
    const others = [
      { x: 0, y: 0, width: this.pageSize.width, height: this.pageSize.height },
      ...[...this.items.values()]
        .filter((item) => item !== target)
        .map((item) => {
          const r = item.getBoundingRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        }),
    ];
    const result = computeSnap(
      { x: box.left, y: box.top, width: box.width, height: box.height },
      others,
      SNAP_PIXELS / zoom,
    );
    if (result.dx !== 0 || result.dy !== 0) {
      target.set({ left: target.left + result.dx, top: target.top + result.dy });
      target.setCoords();
    }
    this.clearGuides();
    for (const guide of result.guides) {
      const coords: [number, number, number, number] =
        guide.orientation === 'vertical'
          ? [guide.position, 0, guide.position, this.pageSize.height]
          : [0, guide.position, this.pageSize.width, guide.position];
      const [x1, y1, x2, y2] = coords;
      const line = previewPath(`M ${x1} ${y1} L ${x2} ${y2}`, {
        stroke: GUIDE_COLOR,
        strokeWidth: 1,
        strokeUniform: true,
        strokeDashArray: PREVIEW_DASH,
        fill: '',
      });
      this.guides.push(line);
      this.canvas.add(line);
    }
  }

  private clearGuides(): void {
    for (const guide of this.guides.splice(0)) {
      this.canvas.remove(guide);
    }
  }

  private onEditingExited(target: FabricObject): void {
    if (!(target instanceof Textbox)) {
      return;
    }
    const frame = frameOf(target);
    if (target === this.pendingText) {
      this.pendingText = null;
      // Fabric still uses the box right after this event, so remove it a moment later.
      setTimeout(() => {
        this.canvas.remove(target);
        this.canvas.requestRenderAll();
      }, 0);
      if (target.text.trim() !== '') {
        this.callbacks.onTextCreated(frame, target.text);
      }
      return;
    }
    const id = this.ids.get(target);
    if (id !== undefined) {
      this.callbacks.onTextEdited(id, target.text, frame);
    }
  }

  private onPointerDown(event: TPointerEventInfo): void {
    const { scenePoint, target, e } = event;
    const point = { x: scenePoint.x, y: scenePoint.y };
    switch (this.tool) {
      case 'select':
        return;
      case 'eyedropper':
        this.callbacks.onPick(point);
        return;
      case 'edit-text':
        // Lines of the PDF are picked in a layer above; here only replaced lines are edited.
        if (target instanceof Textbox && !target.isEditing) {
          this.canvas.setActiveObject(target);
          target.enterEditing();
        }
        return;
      case 'text':
        if (target instanceof Textbox && target !== this.pendingText) {
          this.canvas.setActiveObject(target);
          target.enterEditing();
        } else if (this.pendingText === null) {
          this.startText(scenePoint);
        }
        return;
      case 'polygon':
        this.addPolygonPoint(point);
        return;
      case 'line':
      case 'arrow':
        this.gesture = { kind: 'line', tool: this.tool, start: scenePoint, preview: null };
        return;
      case 'pen':
      case 'highlighter': {
        const pen = isPenEvent(e);
        this.gesture = {
          kind: 'freehand',
          tool: this.tool,
          points: [point],
          pressures: [pen ? (e as PointerEvent).pressure : 1],
          pen,
          preview: null,
        };
        this.updateFreehandPreview();
        return;
      }
      case 'eraser':
        this.gesture = { kind: 'erase', erased: new Set() };
        this.erase(point);
        return;
      case 'rectangle':
      case 'ellipse':
      case 'whiteout':
        this.startBox(this.tool, scenePoint);
        return;
    }
  }

  private onPointerMove({ scenePoint, e }: TPointerEventInfo): void {
    const gesture = this.gesture;
    if (gesture === null) {
      if (this.polygon !== null) {
        this.updatePolygonPreview({ x: scenePoint.x, y: scenePoint.y });
      }
      return;
    }
    switch (gesture.kind) {
      case 'box':
        this.updateBox(gesture, scenePoint, e.shiftKey);
        break;
      case 'line':
        this.updateLinePreview(gesture, this.lineEnd(gesture.start, scenePoint, e.shiftKey));
        break;
      case 'freehand':
        for (const sample of this.samples(e, scenePoint)) {
          gesture.points.push(sample.point);
          gesture.pressures.push(gesture.pen ? sample.pressure : 1);
        }
        this.updateFreehandPreview();
        break;
      case 'erase':
        this.erase({ x: scenePoint.x, y: scenePoint.y });
        break;
    }
  }

  private onPointerUp({ scenePoint, e }: TPointerEventInfo): void {
    const gesture = this.gesture;
    this.gesture = null;
    if (gesture === null) {
      return;
    }
    switch (gesture.kind) {
      case 'box': {
        this.canvas.remove(gesture.preview);
        this.callbacks.onDraw(gesture.tool, this.boxFrame(gesture.start, scenePoint, e.shiftKey));
        break;
      }
      case 'line': {
        if (gesture.preview !== null) {
          this.canvas.remove(gesture.preview);
        }
        const end = this.lineEnd(gesture.start, scenePoint, e.shiftKey);
        this.callbacks.onPath(
          gesture.tool,
          [{ x: gesture.start.x, y: gesture.start.y }, end],
          null,
        );
        break;
      }
      case 'freehand':
        if (gesture.preview !== null) {
          this.canvas.remove(gesture.preview);
        }
        this.callbacks.onPath(gesture.tool, gesture.points, gesture.pen ? gesture.pressures : null);
        break;
      case 'erase':
        for (const id of gesture.erased) {
          const item = this.items.get(id);
          if (item !== undefined) {
            item.opacity = this.layerObjects.get(id)?.object.opacity ?? 1;
          }
        }
        if (gesture.erased.size > 0) {
          this.callbacks.onErase([...gesture.erased]);
        }
        break;
    }
    this.canvas.requestRenderAll();
  }

  /** All pointer positions since the last event (smoother lines with a fast pen). */
  private samples(e: TPointerEvent, last: Point): { point: PlainPoint; pressure: number }[] {
    const coalesced =
      typeof PointerEvent !== 'undefined' && e instanceof PointerEvent
        ? e.getCoalescedEvents()
        : [];
    const events = coalesced.length > 0 ? coalesced : [e];
    return events.map((event) => {
      const point = event === e ? last : this.canvas.getScenePoint(event);
      const pressure = event instanceof PointerEvent ? event.pressure : 1;
      return { point: { x: point.x, y: point.y }, pressure };
    });
  }

  private startText(point: Point): void {
    const { style, width } = this.textDefaults;
    const options = textboxOptions(style, width, this.fonts);
    this.forgetFallbackMeasurements(options.fontFamily);
    const box = newTextbox('');
    box.set(options);
    box.initDimensions();
    // The click marks the top-left corner of the new text box.
    box.set({ left: point.x + width / 2, top: point.y + box.height / 2 });
    this.pendingText = box;
    this.canvas.add(box);
    this.canvas.setActiveObject(box);
    box.enterEditing();
    this.canvas.requestRenderAll();
  }

  private startBox(tool: DrawingTool, start: Point): void {
    const preview = new Rect({
      originX: 'left',
      originY: 'top',
      left: start.x,
      top: start.y,
      width: 0,
      height: 0,
      fill: '',
      stroke: SELECTION_COLOR,
      strokeWidth: 1,
      strokeUniform: true,
      strokeDashArray: PREVIEW_DASH,
      rx: 0,
      selectable: false,
      evented: false,
    });
    if (tool === 'ellipse') {
      preview.set({ rx: 0, ry: 0 });
    }
    this.canvas.add(preview);
    this.gesture = { kind: 'box', tool, start, preview };
  }

  private boxFrame(start: Point, end: Point, constrained: boolean): DisplayFrame {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    if (constrained) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * side;
      dy = Math.sign(dy || 1) * side;
    }
    return {
      center: { x: start.x + dx / 2, y: start.y + dy / 2 },
      width: Math.abs(dx),
      height: Math.abs(dy),
      angle: 0,
    };
  }

  private updateBox(
    gesture: Extract<Gesture, { kind: 'box' }>,
    point: Point,
    constrained: boolean,
  ): void {
    const box = this.boxFrame(gesture.start, point, constrained);
    gesture.preview.set({
      left: box.center.x - box.width / 2,
      top: box.center.y - box.height / 2,
      width: box.width,
      height: box.height,
      ...(gesture.tool === 'ellipse' ? { rx: box.width / 2, ry: box.height / 2 } : {}),
    });
    this.canvas.requestRenderAll();
  }

  private lineEnd(start: Point, end: Point, constrained: boolean): PlainPoint {
    const to = { x: end.x, y: end.y };
    return constrained ? snapAngle45(start, to) : to;
  }

  private updateLinePreview(gesture: Extract<Gesture, { kind: 'line' }>, end: PlainPoint): void {
    if (gesture.preview !== null) {
      this.canvas.remove(gesture.preview);
    }
    const width = this.styles.shape.strokeWidth;
    const start = { x: gesture.start.x, y: gesture.start.y };
    let d = svgPolyline([start, end], false);
    if (gesture.tool === 'arrow') {
      d += ` ${svgPolyline(arrowHead(end, start, width), true)}`;
    }
    const color = this.styles.shape.stroke ?? SELECTION_COLOR;
    gesture.preview = previewPath(d, {
      stroke: color,
      strokeWidth: width,
      fill: gesture.tool === 'arrow' ? color : '',
    });
    this.canvas.add(gesture.preview);
    this.canvas.requestRenderAll();
  }

  private updateFreehandPreview(): void {
    const gesture = this.gesture;
    if (gesture?.kind !== 'freehand') {
      return;
    }
    if (gesture.preview !== null) {
      this.canvas.remove(gesture.preview);
    }
    const style = gesture.tool === 'pen' ? this.styles.pen : this.styles.highlighter;
    const widths = gesture.pressures.map((p) =>
      pressureWidth(style.width, gesture.pen ? p : undefined),
    );
    gesture.preview = previewPath(svgPolyline(strokeOutline(gesture.points, widths), true), {
      fill: style.color,
      opacity: style.opacity,
      globalCompositeOperation: gesture.tool === 'highlighter' ? 'multiply' : 'source-over',
    });
    this.canvas.add(gesture.preview);
    this.canvas.requestRenderAll();
  }

  private erase(point: PlainPoint): void {
    const gesture = this.gesture;
    if (gesture?.kind !== 'erase') {
      return;
    }
    const radius = ERASER_PIXELS / this.canvas.getZoom();
    for (const [id, layerObject] of this.layerObjects) {
      const { object, display } = layerObject;
      if (object.kind !== 'ink' || gesture.erased.has(id)) {
        continue;
      }
      const line = localToDisplay(object.points, display);
      if (distanceToPolyline(point, line) <= radius + object.width / 2) {
        gesture.erased.add(id);
        const item = this.items.get(id);
        if (item !== undefined) {
          item.opacity = ERASED_OPACITY;
        }
      }
    }
    this.canvas.requestRenderAll();
  }

  private addPolygonPoint(point: PlainPoint): void {
    const zoom = this.canvas.getZoom();
    if (this.polygon === null) {
      this.polygon = { points: [point], preview: null };
      return;
    }
    const { points } = this.polygon;
    const first = item(points, 0);
    const last = item(points, -1);
    if (
      points.length >= MIN_POLYGON_POINTS &&
      Math.hypot(point.x - first.x, point.y - first.y) <= CLOSE_POLYGON_PIXELS / zoom
    ) {
      this.finishPolygon();
      return;
    }
    if (Math.hypot(point.x - last.x, point.y - last.y) > DUPLICATE_POINT_PIXELS / zoom) {
      points.push(point);
    }
    this.updatePolygonPreview(point);
  }

  private updatePolygonPreview(cursor: PlainPoint): void {
    const polygon = this.polygon;
    if (polygon === null) {
      return;
    }
    if (polygon.preview !== null) {
      this.canvas.remove(polygon.preview);
    }
    polygon.preview = previewPath(svgPolyline([...polygon.points, cursor], false), {
      stroke: this.styles.shape.stroke ?? SELECTION_COLOR,
      strokeWidth: this.styles.shape.strokeWidth,
      strokeUniform: true,
      fill: '',
    });
    this.canvas.add(polygon.preview);
    this.canvas.requestRenderAll();
  }

  private finishPolygon(): void {
    const polygon = this.polygon;
    if (polygon === null) {
      return;
    }
    this.cancelPolygon();
    this.callbacks.onPath('polygon', polygon.points, null);
  }

  private cancelPolygon(): void {
    if (this.polygon !== null && this.polygon.preview !== null) {
      this.canvas.remove(this.polygon.preview);
    }
    this.polygon = null;
    this.canvas.requestRenderAll();
  }
}

export const fabricObjectLayerFactory: ObjectLayerFactory = {
  create: (host, callbacks, fonts) => new FabricObjectLayer(host, callbacks, fonts),
};

export { FabricTextLayout } from './FabricTextLayout';
