import {
  applyBrightness,
  colorCoreLayerCount,
  heightForUnitLuminance,
  printTopMm,
  stretchToUnit,
  type CoreStop,
  type LayerSettings,
} from './colourCore';

/**
 * One colour-core solid per deck-box face.
 *
 * X is width, Y is face height, Z is up, and the top of the artwork is at
 * maximum Y. The STL origin is the minimum corner. The footprint is the crop
 * size rounded to the detail grid. Each vertex is one image sample, snapped
 * to a layer top from Min Depth up to the first layer top at or above Max
 * Depth. The back is a flat fan at Z = 0 with normals facing down, and the
 * outer wall closes the perimeter.
 */

export type PrintSettings = LayerSettings & {
  /** Nominal back-face width, in millimetres. Each face's STL width follows its crop. */
  width: number;
  /** Shared face height, in millimetres. Width = height × crop aspect. */
  height: number;
  nozzleSize: number;
  borderWidth: number;
  borderDepth: number;
  detailSize: number;
  /**
   * colour-core smoothing slider. The mesh does not extrude borderWidth or borderDepth.
   * Those stay in config and default to 0, matching the exports, which have no border.
   */
  smoothing?: number;
  /** Clamp the aspect-fit width. Absent means no clamp (the 0.2 mm plates are wider than `width`). */
  maxWidth?: number;
};

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  layerHeight: 0.04,
  baseLayerHeight: 0.09,
  width: 82.44,
  height: 105.45,
  nozzleSize: 0.2,
  minDepth: 0.25,
  maxDepth: 2,
  borderWidth: 0,
  borderDepth: 0,
  detailSize: 0.1,
  brightnessAdjust: 0,
  smoothing: 4,
  maxWidth: 120,
};

export const PRINT_SETTINGS_ID = 'default';

/** Keeps a phone from allocating a multi-hundred-megabyte mesh. */
export const MAX_MESH_TRIANGLES = 180_000;

/**
 * Art plates in crop order. The first panel of the picture is the right side
 * of the box, then the spine, then the left side.
 */
export const FACE_NAMES = ['right', 'spine', 'left'] as const;
export type FaceName = (typeof FACE_NAMES)[number];

/**
 * Crop index 0 was stored as "front", then renamed "left", and is now the
 * right side. Index 2 was "back", then "right", and is now the left side.
 */
const LEGACY_FACE_NAMES: Record<string, FaceName> = {
  front: 'right',
  back: 'left',
  left: 'left',
  right: 'right',
  spine: 'spine',
};

export function canonicalFaceName(name: string): FaceName | null {
  return LEGACY_FACE_NAMES[name] ?? null;
}

export function umToMm(um: number): number {
  return um / 1000;
}

export function roundMm(mm: number): number {
  return Math.round(mm * 100) / 100;
}

/**
 * Model width follows the crop. 105.45 × 650/724 = 94.67 (a side face) and
 * 105.45 × 480/614 = 82.44 (the spine).
 */
/** Shrink both axes when the aspect-fit width exceeds the profile bound. */
export function clampToMaxWidth(
  size: { widthMm: number; heightMm: number },
  maxWidth: number | undefined,
): { widthMm: number; heightMm: number } {
  if (maxWidth === undefined || !(maxWidth > 0) || size.widthMm <= maxWidth + 1e-9) return size;
  const scale = maxWidth / size.widthMm;
  return { widthMm: roundMm(maxWidth), heightMm: roundMm(size.heightMm * scale) };
}

export function modelSizeForCrop(
  cropWidthPx: number,
  cropHeightPx: number,
  faceHeightMm: number,
): { widthMm: number; heightMm: number } {
  const heightMm = roundMm(faceHeightMm);
  if (cropWidthPx <= 0 || cropHeightPx <= 0 || faceHeightMm <= 0) {
    return { widthMm: heightMm, heightMm };
  }
  return {
    widthMm: roundMm((faceHeightMm * cropWidthPx) / cropHeightPx),
    heightMm,
  };
}

/** Top grid + one quad per perimeter edge + one triangle per edge for the flat back. */
export function meshTriangleCount(cols: number, rows: number): number {
  return 2 * cols * rows + 6 * (cols + rows);
}

export function meshGrid(
  widthMm: number,
  heightMm: number,
  detailMm: number,
  maxTriangles = MAX_MESH_TRIANGLES,
): { cols: number; rows: number; widthMm: number; heightMm: number; stepMm: number; triangles: number } {
  const detail = Math.max(detailMm, 0.05);
  // 82.55 / 0.1 is 825.4999999999999 in binary, which would miss the 82.6 mm plate.
  const fullCols = Math.max(1, Math.round(widthMm / detail + 1e-6));
  const fullRows = Math.max(1, Math.round(heightMm / detail + 1e-6));
  const plateWidth = fullCols * detail;
  const plateHeight = fullRows * detail;
  let cols = fullCols;
  let rows = fullRows;
  let guard = 0;
  while (meshTriangleCount(cols, rows) > maxTriangles && guard < 32) {
    cols = Math.max(8, Math.round(cols * 0.85));
    rows = Math.max(8, Math.round(rows * 0.85));
    guard += 1;
  }
  return {
    cols,
    rows,
    widthMm: plateWidth,
    heightMm: plateHeight,
    stepMm: plateWidth / cols,
    triangles: meshTriangleCount(cols, rows),
  };
}

export type Vec3 = [number, number, number];

export function triangleBoundsFromStl(bytes: Uint8Array): { min: Vec3; max: Vec3; count: number } {
  const triangles = decodeBinaryStl(bytes);
  return { ...triangleBounds(triangles), count: triangles.length };
}

export type Triangle = {
  normal: Vec3;
  verts: [Vec3, Vec3, Vec3];
};

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function faceNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const n = cross(sub(b, a), sub(c, a));
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [n[0] / len, n[1] / len, n[2] / len];
}

export function encodeBinaryStl(triangles: readonly Triangle[], header = 'colour-core'): Uint8Array {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(header).subarray(0, 80), 0);
  view.setUint32(80, triangles.length, true);
  let offset = 84;
  for (const triangle of triangles) {
    const values = [...triangle.normal, ...triangle.verts[0], ...triangle.verts[1], ...triangle.verts[2]];
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return bytes;
}

export function decodeBinaryStl(bytes: Uint8Array): Triangle[] {
  if (bytes.byteLength < 84) throw new Error('STL is shorter than a binary header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.byteLength < 84 + count * 50) throw new Error('STL triangle count does not fit the file');
  const triangles: Triangle[] = [];
  let offset = 84;
  const readVec = (): Vec3 => {
    const vec: Vec3 = [
      view.getFloat32(offset, true),
      view.getFloat32(offset + 4, true),
      view.getFloat32(offset + 8, true),
    ];
    offset += 12;
    return vec;
  };
  for (let index = 0; index < count; index += 1) {
    const normal = readVec();
    const v1 = readVec();
    const v2 = readVec();
    const v3 = readVec();
    offset += 2;
    triangles.push({ normal, verts: [v1, v2, v3] });
  }
  return triangles;
}

export function stlBounds(bytes: Uint8Array): { min: Vec3; max: Vec3; count: number } {
  if (bytes.byteLength < 84) throw new Error('STL is shorter than a binary header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.byteLength < 84 + count * 50) throw new Error('STL triangle count does not fit the file');
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let triangle = 0; triangle < count; triangle += 1) {
    const base = 84 + triangle * 50 + 12;
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const offset = base + vertex * 12;
      for (let axis = 0; axis < 3; axis += 1) {
        const value = view.getFloat32(offset + axis * 4, true);
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
  }
  return { min, max, count };
}

/** Highest Z at each vertex. The mesh origin is the minimum X/Y corner. Missing samples stay negative infinity. */
export function rasterizeStlHeights(
  bytes: Uint8Array,
  cols: number,
  rows: number,
  widthMm: number,
  heightMm: number,
): Float64Array {
  if (bytes.byteLength < 84) throw new Error('STL is shorter than a binary header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.byteLength < 84 + count * 50) throw new Error('STL triangle count does not fit the file');
  const values = new Float64Array((cols + 1) * (rows + 1));
  values.fill(Number.NEGATIVE_INFINITY);
  for (let triangle = 0; triangle < count; triangle += 1) {
    const base = 84 + triangle * 50 + 12;
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const offset = base + vertex * 12;
      const x = view.getFloat32(offset, true);
      const y = view.getFloat32(offset + 4, true);
      const z = view.getFloat32(offset + 8, true);
      const i = Math.round((x / widthMm) * cols);
      const j = Math.round((y / heightMm) * rows);
      if (i < 0 || j < 0 || i > cols || j > rows) continue;
      const slot = j * (cols + 1) + i;
      if (z > values[slot]) values[slot] = z;
    }
  }
  return values;
}

export function triangleBounds(triangles: readonly Triangle[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const triangle of triangles) {
    for (const vert of triangle.verts) {
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], vert[axis]);
        max[axis] = Math.max(max[axis], vert[axis]);
      }
    }
  }
  return { min, max };
}

export type HeightField = {
  cols: number;
  rows: number;
  widthMm: number;
  heightMm: number;
  /** Vertex Z, length (cols+1)*(rows+1). Row 0 is minimum Y. */
  heights: Float32Array;
  header?: string;
};

function writeNormal(view: DataView, offset: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) {
    nx = 0;
    ny = 0;
    nz = 1;
  } else {
    nx /= len;
    ny /= len;
    nz /= len;
  }
  view.setFloat32(offset, nx, true);
  view.setFloat32(offset + 4, ny, true);
  view.setFloat32(offset + 8, nz, true);
  view.setFloat32(offset + 12, ax, true);
  view.setFloat32(offset + 16, ay, true);
  view.setFloat32(offset + 20, az, true);
  view.setFloat32(offset + 24, bx, true);
  view.setFloat32(offset + 28, by, true);
  view.setFloat32(offset + 32, bz, true);
  view.setFloat32(offset + 36, cx, true);
  view.setFloat32(offset + 40, cy, true);
  view.setFloat32(offset + 44, cz, true);
  view.setUint16(offset + 48, 0, true);
  return offset + 50;
}

/**
 * Solid colour core. The top is the heightfield, including the far edges.
 * The back is one triangle per perimeter edge, fanned from the plate centre
 * at Z = 0, wound so the normal points down.
 */
export function encodeHeightfieldStl(field: HeightField): Uint8Array {
  const { cols, rows, widthMm, heightMm, heights } = field;
  const expected = (cols + 1) * (rows + 1);
  if (heights.length !== expected) {
    throw new Error(`Height field has ${heights.length} vertices, expected ${expected}`);
  }
  if (cols < 1 || rows < 1 || widthMm <= 0 || heightMm <= 0) {
    throw new Error('Height field must have a positive grid');
  }
  const count = meshTriangleCount(cols, rows);
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(field.header ?? 'colour-core').subarray(0, 80), 0);
  view.setUint32(80, count, true);
  let offset = 84;
  const xAt = (i: number) => (i / cols) * widthMm;
  const yAt = (j: number) => (j / rows) * heightMm;
  const zAt = (i: number, j: number) => heights[j * (cols + 1) + i];
  const tri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ) => {
    offset = writeNormal(view, offset, ax, ay, az, bx, by, bz, cx, cy, cz);
  };
  const quad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
  ) => {
    tri(ax, ay, az, bx, by, bz, cx, cy, cz);
    tri(ax, ay, az, cx, cy, cz, dx, dy, dz);
  };

  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < cols; i += 1) {
      quad(
        xAt(i), yAt(j), zAt(i, j),
        xAt(i + 1), yAt(j), zAt(i + 1, j),
        xAt(i + 1), yAt(j + 1), zAt(i + 1, j + 1),
        xAt(i), yAt(j + 1), zAt(i, j + 1),
      );
    }
  }
  for (let j = 0; j < rows; j += 1) {
    quad(
      xAt(0), yAt(j + 1), 0,
      xAt(0), yAt(j), 0,
      xAt(0), yAt(j), zAt(0, j),
      xAt(0), yAt(j + 1), zAt(0, j + 1),
    );
    quad(
      xAt(cols), yAt(j), 0,
      xAt(cols), yAt(j + 1), 0,
      xAt(cols), yAt(j + 1), zAt(cols, j + 1),
      xAt(cols), yAt(j), zAt(cols, j),
    );
  }
  for (let i = 0; i < cols; i += 1) {
    quad(
      xAt(i + 1), yAt(0), 0,
      xAt(i + 1), yAt(0), zAt(i + 1, 0),
      xAt(i), yAt(0), zAt(i, 0),
      xAt(i), yAt(0), 0,
    );
    quad(
      xAt(i), yAt(rows), 0,
      xAt(i), yAt(rows), zAt(i, rows),
      xAt(i + 1), yAt(rows), zAt(i + 1, rows),
      xAt(i + 1), yAt(rows), 0,
    );
  }

  const loop: Array<[number, number]> = [];
  for (let j = 0; j <= rows; j += 1) loop.push([0, j]);
  for (let i = 1; i <= cols; i += 1) loop.push([i, rows]);
  for (let j = rows - 1; j >= 0; j -= 1) loop.push([cols, j]);
  for (let i = cols - 1; i >= 1; i -= 1) loop.push([i, 0]);
  for (let index = 0; index < loop.length; index += 1) {
    const [i0, j0] = loop[index];
    const [i1, j1] = loop[(index + 1) % loop.length];
    tri(widthMm / 2, heightMm / 2, 0, xAt(i0), yAt(j0), 0, xAt(i1), yAt(j1), 0);
  }
  return bytes;
}

/**
 * Map a per-cell luminance field onto vertices. The print mesh does not use
 * this. `lipMm` still drops the +X and +Y edges for callers that want that
 * older shape.
 */
export function buildVertexHeights(input: {
  cols: number;
  rows: number;
  /** Already stretched 0..1, length cols*rows. Row 0 is minimum Y (image bottom). */
  unit: Float32Array;
  minDepth: number;
  actualDepth: number;
  lipMm: number;
}): Float32Array {
  const { cols, rows } = input;
  if (input.unit.length !== cols * rows) {
    throw new Error(`Expected ${cols * rows} luminance samples`);
  }
  const heights = new Float32Array((cols + 1) * (rows + 1));
  for (let j = 0; j <= rows; j += 1) {
    for (let i = 0; i <= cols; i += 1) {
      const lip = i === cols || j === rows;
      const z = lip
        ? input.lipMm
        : heightForUnitLuminance(input.unit[j * cols + i], input.minDepth, input.actualDepth);
      heights[j * (cols + 1) + i] = z;
    }
  }
  return heights;
}

export type FaceMesh = {
  widthMm: number;
  heightMm: number;
  cols: number;
  rows: number;
  stepMm: number;
  triangles: number;
  stl: Uint8Array;
  actualDepthMm: number;
  layerCount: number;
};

type HeightInput = {
  rgba: Uint8ClampedArray | Uint8Array;
  /** Pixel size of `rgba`. */
  imageWidth: number;
  imageHeight: number;
  /** Crop pixel size used for the plate aspect. Defaults to the raster size. */
  cropWidthPx?: number;
  cropHeightPx?: number;
  settings: PrintSettings;
  stops: readonly CoreStop[];
  smoothing?: number;
  maxTriangles?: number;
};

type PreparedHeights = {
  cols: number;
  rows: number;
  widthMm: number;
  heightMm: number;
  stepMm: number;
  heights: Float32Array;
  actualDepthMm: number;
  layerCount: number;
  triangles: number;
};

function channelPlane(rgba: ArrayLike<number>, width: number, height: number, channel: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let index = 0; index < out.length; index += 1) out[index] = rgba[index * 4 + channel];
  return out;
}

/** Pixel-space bilinear, clamped at the edges. */
function bilinearPx(src: Float32Array, width: number, height: number, px: number, py: number): number {
  if (width <= 0 || height <= 0) return 0;
  const x = Math.min(width - 1, Math.max(0, px));
  const y = Math.min(height - 1, Math.max(0, py));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const top = src[y0 * width + x0] * (1 - fx) + src[y0 * width + x1] * fx;
  const bottom = src[y1 * width + x0] * (1 - fx) + src[y1 * width + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * One luminance sample per mesh vertex. Each channel is resampled at pixel
 * centres, rounded to 8 bits, then weighted 0.30 red / 0.55 green / 0.15 blue.
 * Row 0 is minimum Y, which is the bottom of the image.
 */
function vertexLuminance(
  rgba: ArrayLike<number>,
  imageWidth: number,
  imageHeight: number,
  cols: number,
  rows: number,
): Float32Array {
  const nx = cols + 1;
  const ny = rows + 1;
  const red = channelPlane(rgba, imageWidth, imageHeight, 0);
  const green = channelPlane(rgba, imageWidth, imageHeight, 1);
  const blue = channelPlane(rgba, imageWidth, imageHeight, 2);
  const luma = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j += 1) {
    const py = (1 - (j + 0.5) / ny) * imageHeight - 0.5;
    for (let i = 0; i < nx; i += 1) {
      const px = ((i + 0.5) / nx) * imageWidth - 0.5;
      const r = Math.round(bilinearPx(red, imageWidth, imageHeight, px, py));
      const g = Math.round(bilinearPx(green, imageWidth, imageHeight, px, py));
      const b = Math.round(bilinearPx(blue, imageWidth, imageHeight, px, py));
      luma[j * nx + i] = 0.3 * r + 0.55 * g + 0.15 * b;
    }
  }
  return luma;
}

/** Nearest layer top, clamped to [min depth, print top]. */
function snapToLayerTop(z: number, settings: PrintSettings, minDepth: number, top: number): number {
  const step = settings.layerHeight;
  if (!(step > 0)) return Math.min(top, Math.max(minDepth, z));
  const snapped = settings.baseLayerHeight + Math.round((z - settings.baseLayerHeight) / step) * step;
  const clamped = Math.min(top, Math.max(minDepth, snapped));
  return Math.round(clamped * 1e5) / 1e5;
}

function prepareHeights(input: HeightInput): PreparedHeights {
  if (input.stops.length === 0) throw new Error('Choose at least one filament');
  const fitted = modelSizeForCrop(
    input.cropWidthPx ?? input.imageWidth,
    input.cropHeightPx ?? input.imageHeight,
    input.settings.height,
  );
  const size = clampToMaxWidth(fitted, input.settings.maxWidth);
  const grid = meshGrid(size.widthMm, size.heightMm, input.settings.detailSize, input.maxTriangles);
  const { cols, rows } = grid;
  // Filament choice does not change the height. The brightest sample maps to
  // the print top, then brightness adjust shifts that. Every vertex, including
  // the far edges, keeps its own sample.
  const shifted = applyBrightness(
    stretchToUnit(vertexLuminance(input.rgba, input.imageWidth, input.imageHeight, cols, rows)),
    input.settings.brightnessAdjust ?? 0,
  );
  const top = printTopMm(input.settings);
  const minDepth = input.settings.minDepth;
  const heights = new Float32Array(shifted.length);
  let maxUnit = 0;
  for (let index = 0; index < shifted.length; index += 1) {
    const unit = shifted[index];
    if (unit > maxUnit) maxUnit = unit;
    heights[index] = snapToLayerTop(minDepth + unit * (top - minDepth), input.settings, minDepth, top);
  }
  const layerCount = colorCoreLayerCount(input.settings);
  // Peak before the layer snap. With no brightness adjust the brightest
  // vertex lands on the print top, which prints as 2.01 at 0.2 mm. The
  // reference export's Actual Thickness is a few ten-thousandths lower
  // (2.00949 and 2.00941 on the two checked faces), about 0.9997 of the
  // way from min depth to that top.
  const actualDepthMm = minDepth + maxUnit * (top - minDepth);
  return {
    cols,
    rows,
    widthMm: grid.widthMm,
    heightMm: grid.heightMm,
    stepMm: grid.stepMm,
    heights,
    actualDepthMm,
    layerCount,
    triangles: grid.triangles,
  };
}

export function buildFaceMesh(input: HeightInput & { header?: string }): FaceMesh {
  const field = prepareHeights(input);
  const stl = encodeHeightfieldStl({
    cols: field.cols,
    rows: field.rows,
    widthMm: field.widthMm,
    heightMm: field.heightMm,
    heights: field.heights,
    header: input.header ?? 'colour-core',
  });
  return {
    widthMm: field.widthMm,
    heightMm: field.heightMm,
    cols: field.cols,
    rows: field.rows,
    stepMm: field.stepMm,
    triangles: field.triangles,
    stl,
    actualDepthMm: field.actualDepthMm,
    layerCount: field.layerCount,
  };
}

export type ReliefSurface = {
  widthMm: number;
  heightMm: number;
  cols: number;
  rows: number;
  /** STL space shifted so the plate is centred. The print file itself starts at the minimum corner. */
  positions: Float32Array;
  uvs: Float32Array;
  index: Uint32Array;
  actualDepthMm: number;
};

/** Step between displayed vertices. 1 keeps every 0.1 mm sample. */
export function reliefStride(cols: number, rows: number, maxTriangles = 60_000): number {
  const full = 2 * Math.max(1, cols) * Math.max(1, rows);
  if (full <= maxTriangles) return 1;
  return Math.max(1, Math.ceil(Math.sqrt(full / maxTriangles)));
}

function axisIndexes(count: number, stride: number): number[] {
  const indexes: number[] = [];
  const step = Math.max(1, stride);
  for (let index = 0; index < count; index += step) indexes.push(index);
  if (indexes[indexes.length - 1] !== count) indexes.push(count);
  return indexes;
}

/**
 * Front surface of a face, in the same height field as the print STL.
 * The grid is built at full detail, then vertices are stepped so the
 * preview stays light enough to rebuild while the sliders move.
 */
export function buildReliefSurface(input: HeightInput): ReliefSurface {
  const field = prepareHeights({ ...input, maxTriangles: Number.POSITIVE_INFINITY });
  const stride = reliefStride(field.cols, field.rows, input.maxTriangles ?? 60_000);
  const xs = axisIndexes(field.cols, stride);
  const ys = axisIndexes(field.rows, stride);
  const positions = new Float32Array(xs.length * ys.length * 3);
  const uvs = new Float32Array(xs.length * ys.length * 2);
  // The box preview translates by the plate centre, so this surface stays centred.
  const xAt = (i: number) => -field.widthMm / 2 + (i / field.cols) * field.widthMm;
  const yAt = (j: number) => -field.heightMm / 2 + (j / field.rows) * field.heightMm;
  let vertex = 0;
  for (const j of ys) {
    for (const i of xs) {
      positions[vertex * 3] = xAt(i);
      positions[vertex * 3 + 1] = yAt(j);
      positions[vertex * 3 + 2] = field.heights[j * (field.cols + 1) + i];
      uvs[vertex * 2] = i / field.cols;
      uvs[vertex * 2 + 1] = j / field.rows;
      vertex += 1;
    }
  }
  const index = new Uint32Array((xs.length - 1) * (ys.length - 1) * 6);
  let cursor = 0;
  const columns = xs.length;
  for (let y = 0; y < ys.length - 1; y += 1) {
    for (let x = 0; x < xs.length - 1; x += 1) {
      const a = y * columns + x;
      const b = a + 1;
      const c = a + columns + 1;
      const d = a + columns;
      index[cursor] = a;
      index[cursor + 1] = b;
      index[cursor + 2] = c;
      index[cursor + 3] = a;
      index[cursor + 4] = c;
      index[cursor + 5] = d;
      cursor += 6;
    }
  }
  return {
    widthMm: field.widthMm,
    heightMm: field.heightMm,
    cols: xs.length - 1,
    rows: ys.length - 1,
    positions,
    uvs,
    index,
    actualDepthMm: field.actualDepthMm,
  };
}

export function heightRange(heights: ArrayLike<number>): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let index = 0; index < heights.length; index += 1) {
    const value = heights[index];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

export { mmToUm } from './colourCore';
