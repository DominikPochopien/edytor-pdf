import { item } from '../../domain/arrays';
import type { FabricObject, TPointerEvent, TPointerEventInfo } from 'fabric';
import {
  ActiveSelection,
  Canvas,
  cache,
  FabricImage,
  Path,
  Point,
  Rect,
  Textbox,
  util,
} from 'fabric';
import type {
  DrawingTool,
  EditorTool,
  LayerFonts,
  LayerObject,
  LayerTextProxy,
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
  COMMON_ITEM_OPTIONS,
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
const HOVER_COLOR = 'rgba(47, 95, 208, 0.55)';
/** Near the edge of a text frame (CSS pixels) the cursor moves the text; inside it is an I-beam. */
const EDGE_PIXELS = 5;
const TRANSPARENT = 'rgba(0, 0, 0, 0)';
const HALF_TURN_DEGREES = 180;
/** A dropped picture of PDF text is removed after this long even if no new bitmap came (ms). */
const PREVIEW_TIMEOUT_MS = 10_000;
/** The cover hiding the original text reaches this far past its frame (display points). */
const COVER_PADDING = 0.75;
const RGB_CHANNELS = 3;
const RGBA_CHANNELS = 4;
const OPAQUE = 255;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;

interface Placement {
  readonly left: number;
  readonly top: number;
  readonly angle: number;
}

interface TextPreview {
  /** The picture of the text that goes with the frame. */
  readonly image: FabricImage;
  /** Paper colour over the text's original place, so the text does not stay there. */
  readonly cover: Rect;
  /** Version of the page bitmap when the drag started; a newer one shows the moved text. */
  readonly since: number;
  /** Where the picture stays after the drop (until the new bitmap is on screen). */
  pinned: Placement | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The most common opaque colour along the edges of a picture (the paper around the text). */
function paperColor(picture: HTMLCanvasElement): string {
  const context = picture.getContext('2d');
  if (context === null) {
    return '#ffffff';
  }
  const { width, height } = picture;
  const counts = new Map<string, number>();
  const count = (data: Uint8ClampedArray): void => {
    for (let i = 0; i + RGB_CHANNELS < data.length; i += RGBA_CHANNELS) {
      if (data[i + RGB_CHANNELS] !== OPAQUE) {
        continue;
      }
      const key = [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0]
        .map((c) => c.toString(HEX_RADIX).padStart(HEX_DIGITS, '0'))
        .join('');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  };
  count(context.getImageData(0, 0, width, 1).data);
  count(context.getImageData(0, height - 1, width, 1).data);
  count(context.getImageData(0, 0, 1, height).data);
  count(context.getImageData(width - 1, 0, 1, height).data);
  let best = 'ffffff';
  let most = 0;
  for (const [key, n] of counts) {
    if (n > most) {
      best = key;
      most = n;
    }
  }
  return `#${best}`;
}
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
  /** PDF text frames by id. */
  private readonly proxies = new Map<string, Rect>();
  /** Proxies showing a picture of their text (while dragged and until the new bitmap). */
  private readonly previews = new Map<Rect, TextPreview>();
  /** Dropped pictures whose frame is gone (the block got a new id); kept until the bitmap. */
  private orphanPreviews: TextPreview[] = [];
  private drawnVersion = 0;
  /** Pictures of PDF text taken when a drag starts, shown once it moves. */
  private readonly pendingPreviews = new Map<
    Rect,
    { readonly image: FabricImage; readonly cover: Rect }
  >();
  /** An eyedropper click is in progress: the selection it sets is not undone by Fabric. */
  private picking = false;
  private readonly hover: Rect;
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
      selectionColor: 'rgba(47, 95, 208, 0.08)',
      selectionBorderColor: SELECTION_COLOR,
      selectionLineWidth: 1,
    });
    this.hover = new Rect({
      ...COMMON_ITEM_OPTIONS,
      fill: '',
      stroke: HOVER_COLOR,
      strokeWidth: 1,
      strokeUniform: true,
      selectable: false,
      evented: false,
      visible: false,
      excludeFromExport: true,
    });
    this.canvas.add(this.hover);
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
    const members = this.detachSelection();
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
      // PDF text frames stay below the added objects.
      this.canvas.moveObjectTo(item, this.proxies.size + index);
    });
    this.reattachSelection(members);
    this.applyTool();
    this.startRequestedEditing();
    this.canvas.requestRenderAll();
  }

  setTextProxies(proxies: readonly LayerTextProxy[], drawn: number): void {
    this.drawnVersion = drawn;
    const members = this.detachSelection();
    const wanted = new Set(proxies.map((p) => p.id));
    for (const [id, proxy] of this.proxies) {
      if (!wanted.has(id)) {
        this.canvas.remove(proxy);
        this.proxies.delete(id);
        const preview = this.previews.get(proxy);
        if (preview !== undefined && preview.pinned !== null && drawn <= preview.since) {
          this.previews.delete(proxy);
          this.orphanPreviews.push(preview);
        } else {
          this.clearPreview(proxy);
        }
      }
    }
    this.orphanPreviews = this.orphanPreviews.filter((preview) => {
      if (drawn > preview.since) {
        this.removePreviewObjects(preview);
        return false;
      }
      return true;
    });
    proxies.forEach(({ id, frame }, index) => {
      let proxy = this.proxies.get(id);
      if (proxy === undefined) {
        proxy = new Rect({
          ...COMMON_ITEM_OPTIONS,
          fill: TRANSPARENT,
          strokeWidth: 0,
          hasControls: false,
          lockRotation: true,
          lockScalingX: true,
          lockScalingY: true,
          hoverCursor: 'move',
        });
        this.ids.set(proxy, id);
        this.proxies.set(id, proxy);
        this.canvas.add(proxy);
      }
      const preview = this.previews.get(proxy);
      if (preview !== undefined && preview.pinned !== null && drawn > preview.since) {
        this.clearPreview(proxy);
      }
      // A dropped frame stays where it was dropped until the page shows the moved text (the
      // text model may still describe the old place for a moment).
      const waiting = (this.previews.get(proxy)?.pinned ?? null) !== null;
      if (!(proxy.group instanceof ActiveSelection) && !waiting) {
        proxy.set({
          left: frame.center.x,
          top: frame.center.y,
          width: frame.width,
          height: frame.height,
          angle: frame.angle,
        });
        proxy.setCoords();
      }
      this.canvas.moveObjectTo(proxy, index);
    });
    this.reattachSelection(members);
    this.syncPreviews();
    this.applyTool();
    this.canvas.requestRenderAll();
  }

  startEditing(id: ObjectId): void {
    this.editRequest = id;
    this.startRequestedEditing();
  }

  setSelection(ids: readonly ObjectId[]): void {
    const targets = ids.flatMap((id) => this.itemOf(id) ?? []);
    const current = this.canvas.getActiveObjects();
    if (
      (targets.length === current.length && targets.every((t) => current.includes(t))) ||
      (targets.length === 0 && this.pendingText !== null && current.includes(this.pendingText))
    ) {
      return;
    }
    if (targets.length === 0) {
      this.syncingSelection = true;
      this.canvas.discardActiveObject();
      this.syncingSelection = false;
    } else {
      this.selectAll(targets);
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
    return [...this.items.values(), ...this.proxies.values()].some(
      (item) => item.visible && item.containsPoint(scene),
    );
  }

  dispose(): void {
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
    document.removeEventListener('keydown', this.onKeyDown);
    for (const preview of [...this.previews.values(), ...this.orphanPreviews]) {
      if (preview.timer !== null) {
        clearTimeout(preview.timer);
      }
    }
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
    this.selectAll([item]);
  }

  private itemOf(id: string): FabricObject | undefined {
    return this.items.get(id) ?? this.proxies.get(id);
  }

  /** Selects one object, or several as a group that can only be moved together. */
  private selectAll(targets: readonly FabricObject[]): void {
    this.syncingSelection = true;
    try {
      const [single] = targets;
      if (targets.length === 1 && single !== undefined) {
        this.canvas.setActiveObject(single);
        return;
      }
      const group = new ActiveSelection([...targets], { canvas: this.canvas });
      this.prepareGroup(group);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Fabric's own group type
      this.canvas.setActiveObject(group);
    } finally {
      this.syncingSelection = false;
    }
  }

  /** Several objects are moved together; resizing and rotating them together is not offered. */
  private prepareGroup(group: ActiveSelection): void {
    group.set({
      hasControls: false,
      lockRotation: true,
      lockScalingX: true,
      lockScalingY: true,
      borderColor: SELECTION_COLOR,
      borderDashArray: PREVIEW_DASH,
    });
  }

  /** Ungroups a multiple selection (positions are then absolute again) and returns its members. */
  private detachSelection(): FabricObject[] | null {
    const active = this.canvas.getActiveObject();
    if (!(active instanceof ActiveSelection)) {
      return null;
    }
    const members = active.getObjects();
    this.syncingSelection = true;
    this.canvas.discardActiveObject();
    this.syncingSelection = false;
    return members;
  }

  private reattachSelection(members: FabricObject[] | null): void {
    if (members === null) {
      return;
    }
    const alive = members.filter((m) => this.canvas.getObjects().includes(m));
    if (alive.length > 0) {
      this.selectAll(alive);
    }
  }

  /**
   * While PDF text is dragged (and until the new page bitmap is shown), a picture of it, cut
   * from the page bitmap, goes with its frame.
   */
  private preparePreview(proxy: Rect): { image: FabricImage; cover: Rect } | null {
    const page = this.callbacks.pageImage();
    if (page === null || this.previews.has(proxy) || this.pageSize.width === 0) {
      return null;
    }
    const scale = page.width / this.pageSize.width;
    const width = Math.max(1, Math.ceil(proxy.width * scale));
    const height = Math.max(1, Math.ceil(proxy.height * scale));
    const picture = document.createElement('canvas');
    picture.width = width;
    picture.height = height;
    const context = picture.getContext('2d');
    if (context === null) {
      return null;
    }
    const placed = util.qrDecompose(proxy.calcTransformMatrix());
    context.setTransform(scale, 0, 0, scale, width / 2, height / 2);
    context.rotate((-Number(placed.angle) * Math.PI) / HALF_TURN_DEGREES);
    context.translate(-placed.translateX, -placed.translateY);
    context.drawImage(page, 0, 0, this.pageSize.width, this.pageSize.height);
    const image = new FabricImage(picture, {
      originX: 'center',
      originY: 'center',
      scaleX: 1 / scale,
      scaleY: 1 / scale,
      selectable: false,
      evented: false,
      objectCaching: false,
      excludeFromExport: true,
    });
    const cover = new Rect({
      originX: 'center',
      originY: 'center',
      left: placed.translateX,
      top: placed.translateY,
      angle: placed.angle,
      width: proxy.width + 2 * COVER_PADDING,
      height: proxy.height + 2 * COVER_PADDING,
      fill: paperColor(picture),
      strokeWidth: 0,
      selectable: false,
      evented: false,
      objectCaching: false,
      excludeFromExport: true,
    });
    return { image, cover };
  }

  /** Shows the pictures prepared when the drag started (only once something really moves). */
  private showPreviews(): void {
    for (const [proxy, { image, cover }] of this.pendingPreviews) {
      // A new drag of text still waiting for its bitmap keeps the cover of the old place.
      this.clearPreview(proxy);
      this.previews.set(proxy, {
        image,
        cover,
        since: this.drawnVersion,
        pinned: null,
        timer: null,
      });
      this.canvas.add(cover);
      this.canvas.add(image);
    }
    this.pendingPreviews.clear();
    this.syncPreviews();
  }

  /** Pictures of dragged text follow their frames (or stay where they were dropped). */
  private syncPreviews(): void {
    for (const [proxy, { image, cover, pinned }] of this.previews) {
      const placed: Placement =
        pinned ??
        (() => {
          const m = util.qrDecompose(proxy.calcTransformMatrix());
          return { left: m.translateX, top: m.translateY, angle: m.angle };
        })();
      image.set(placed);
      image.setCoords();
      // The cover lies under everything added; the picture above everything.
      this.canvas.sendObjectToBack(cover);
      this.canvas.bringObjectToFront(image);
    }
  }

  /** The drop: pictures stay at their new place until the page bitmap shows the moved text. */
  private pinPreviews(moved: boolean): void {
    for (const [proxy, preview] of [...this.previews]) {
      if (preview.pinned !== null) {
        continue;
      }
      if (!moved) {
        this.clearPreview(proxy);
        continue;
      }
      const m = util.qrDecompose(proxy.calcTransformMatrix());
      preview.pinned = { left: m.translateX, top: m.translateY, angle: m.angle };
      preview.timer = setTimeout(() => {
        if (this.previews.get(proxy) === preview) {
          this.previews.delete(proxy);
        }
        this.orphanPreviews = this.orphanPreviews.filter((p) => p !== preview);
        this.removePreviewObjects(preview);
        this.canvas.requestRenderAll();
      }, PREVIEW_TIMEOUT_MS);
    }
    this.syncPreviews();
    this.canvas.requestRenderAll();
  }

  private clearPreview(proxy: Rect): void {
    const preview = this.previews.get(proxy);
    if (preview !== undefined) {
      this.removePreviewObjects(preview);
      this.previews.delete(proxy);
    }
  }

  private removePreviewObjects(preview: TextPreview): void {
    if (preview.timer !== null) {
      clearTimeout(preview.timer);
    }
    this.canvas.remove(preview.image);
    this.canvas.remove(preview.cover);
  }

  /** Hover frame and cursor: the edge of a text frame moves it, its inside is text. */
  private updateHover(target: FabricObject | undefined, scene: Point): void {
    const text = target !== undefined && (target instanceof Textbox || this.isProxy(target));
    if (!text || this.tool !== 'select' || target === this.canvas.getActiveObject()) {
      if (this.hover.visible) {
        this.hover.set({ visible: false });
        this.canvas.requestRenderAll();
      }
      return;
    }
    const center = target.getCenterPoint();
    const width = target.width * target.scaleX;
    const height = target.height * target.scaleY;
    this.hover.set({
      visible: true,
      left: center.x,
      top: center.y,
      width,
      height,
      angle: target.angle,
    });
    this.hover.setCoords();
    this.canvas.bringObjectToFront(this.hover);
    const local = scene.transform(
      util.invertTransform(
        util.composeMatrix({ translateX: center.x, translateY: center.y, angle: target.angle }),
      ),
    );
    const edge = EDGE_PIXELS / this.canvas.getZoom();
    const nearEdge = Math.abs(local.x) > width / 2 - edge || Math.abs(local.y) > height / 2 - edge;
    target.hoverCursor = nearEdge ? 'move' : 'text';
    this.canvas.requestRenderAll();
  }

  private isProxy(target: FabricObject): target is Rect {
    const id = this.ids.get(target);
    return id !== undefined && this.proxies.get(id) === target;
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
    // PDF text is picked by its own layer in the "edit text" tool; here only in "select".
    for (const proxy of this.proxies.values()) {
      proxy.selectable = selecting;
      proxy.evented = selecting;
      proxy.visible = selecting;
    }
    this.canvas.selection = selecting;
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
    this.canvas.on('object:modified', ({ target, action, transform }) => {
      this.clearGuides();
      if ((target instanceof ActiveSelection || this.isProxy(target)) && transform !== undefined) {
        // A group or PDF text only moves: report the move, the model then puts it in place.
        const dx = target.left - transform.original.left;
        const dy = target.top - transform.original.top;
        const ids =
          target instanceof ActiveSelection
            ? target.getObjects().flatMap((o) => this.ids.get(o) ?? [])
            : [this.ids.get(target) ?? ''];
        const moved = action === 'drag' && (dx !== 0 || dy !== 0);
        this.pinPreviews(moved);
        if (moved) {
          this.callbacks.onMove(ids, dx, dy);
        }
        return;
      }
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
    this.canvas.on('before:transform', ({ transform }) => {
      const { target } = transform;
      const moved = target instanceof ActiveSelection ? target.getObjects() : [target];
      this.pendingPreviews.clear();
      for (const object of moved) {
        const prepared = this.isProxy(object) ? this.preparePreview(object) : null;
        if (prepared !== null && this.isProxy(object)) {
          this.pendingPreviews.set(object, prepared);
        }
      }
    });
    this.canvas.on('object:moving', ({ target, e }) => {
      this.hover.set({ visible: false });
      // Alt moves freely, without snapping to guides.
      if (e.altKey) {
        this.clearGuides();
      } else {
        this.snap(target);
      }
      this.showPreviews();
    });
    this.canvas.on('mouse:up', () => {
      this.clearGuides();
      this.pendingPreviews.clear();
      // A drag that ended without a move report (e.g. released outside) leaves no picture.
      this.pinPreviews(false);
      this.picking = false;
    });
    this.canvas.on('text:editing:exited', ({ target }) => {
      this.onEditingExited(target);
    });
    const onSelection = (): void => {
      if (this.syncingSelection || this.picking) {
        return;
      }
      const active = this.canvas.getActiveObject();
      if (active instanceof ActiveSelection) {
        this.prepareGroup(active);
      }
      this.hover.set({ visible: false });
      this.callbacks.onSelect(this.canvas.getActiveObjects().flatMap((o) => this.ids.get(o) ?? []));
    };
    this.canvas.on('selection:created', onSelection);
    this.canvas.on('selection:updated', onSelection);
    this.canvas.on('selection:cleared', onSelection);

    this.canvas.on('mouse:down', (event) => {
      this.onPointerDown(event);
    });
    this.canvas.on('mouse:move', (event) => {
      if (this.gesture === null && !('touches' in event.e) && event.e.buttons === 0) {
        this.updateHover(event.target, event.scenePoint);
      }
      this.onPointerMove(event);
    });
    this.canvas.on('mouse:out', () => {
      if (this.hover.visible) {
        this.hover.set({ visible: false });
        this.canvas.requestRenderAll();
      }
    });
    this.canvas.on('mouse:up', (event) => {
      this.onPointerUp(event);
    });
    this.canvas.on('mouse:dblclick', ({ target, scenePoint }) => {
      if (this.polygon !== null) {
        this.finishPolygon();
        return;
      }
      if (target !== undefined && this.isProxy(target) && this.tool === 'select') {
        this.callbacks.onEditTextProxy(this.ids.get(target) ?? '', {
          x: scenePoint.x,
          y: scenePoint.y,
        });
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
      ...[...this.items.values(), ...this.proxies.values()]
        .filter(
          (item) =>
            item !== target &&
            !(target instanceof ActiveSelection && target.getObjects().includes(item)),
        )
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
        this.picking = true;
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
