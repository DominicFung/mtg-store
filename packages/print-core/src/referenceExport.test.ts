import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { PNG } from 'pngjs';
import { formatDetails, hexToRgb, printTopMm, type CoreStop } from './colourCore';
import { parsePrintDescription } from './printDescription';
import { LAUNCH_PROFILES, profileToSettings } from './profiles';
import { rasterizeStlHeights, stlBounds, type PrintSettings } from './printGeometry';
import { renderFaceMesh } from './renderFaceStl';

const images = new URL('../../../web/public/examples/winter-dogs/', import.meta.url);
const fixtureText = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

const referenceLevels = JSON.parse(readFileSync(new URL('../fixtures/reference-vertex-levels.json', import.meta.url), 'utf8')) as {
  minMm: number;
  stepMm: number;
  faces: Array<{
    image: string;
    describe: string;
    project: string;
    widthMm: number;
    heightMm: number;
    plateWidthMm: number;
    plateHeightMm: number;
    cols: number;
    rows: number;
    actual: number;
    is: number[];
    js: number[];
    levels: string;
  }>;
};

const SETTINGS = {
  layerHeight: 0.04,
  baseLayerHeight: 0.09,
  minDepth: 0.25,
  maxDepth: 2,
};

const STACK: Array<[string, string, string, string, number, number]> = [
  ['PETG', 'JAYO', 'Black', '#000000', 0.3, 2],
  ['PLA', 'BambuLab Matte', 'Dark Brown', '#7d6556', 2, 5],
  ['PLA', 'BambuLab Basic', 'Blue', '#000e5b', 4, 12],
  ['PLA', 'BambuLab Matte', 'Lilac Purple', '#ae96d4', 2, 17],
  ['PLA', 'BambuLab Basic', 'Beige', '#e7ceb5', 8, 34],
  ['PLA', 'Hatchbox', 'Pink', '#ff81ba', 12, 38],
  ['PLA', 'BambuLab Basic', 'Jade White', '#ffffff', 5, 49],
];

const LIBRARY = [
  'elegoo-pla-black',
  'polyterra-pla-wood-brown',
  'elegoo-pla-dark-blue',
  'elegoo-matte-pla-lavender-purple',
  'elegoo-pla-beige',
  'elegoo-matte-pla-sakura-pink',
  'deeplee-matte-white',
];

function referenceStops(): CoreStop[] {
  return STACK.map(([type, brand, name, hex, td, endLayer]) => ({
    filament: { type, brand, name, td },
    rgb: hexToRgb(hex),
    endLayer,
  }));
}

function profileSettings(): PrintSettings {
  return profileToSettings(LAUNCH_PROFILES[0]);
}

/** Triangles that lie on Z = 0, split by the sign of their winding. */
function bottomFacing(bytes: Uint8Array): { down: number; up: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  let down = 0;
  let up = 0;
  for (let triangle = 0; triangle < count; triangle += 1) {
    const base = 84 + triangle * 50 + 12;
    const z0 = view.getFloat32(base + 8, true);
    const z1 = view.getFloat32(base + 20, true);
    const z2 = view.getFloat32(base + 32, true);
    if (z0 > 1e-5 || z1 > 1e-5 || z2 > 1e-5) continue;
    const ax = view.getFloat32(base, true);
    const ay = view.getFloat32(base + 4, true);
    const bx = view.getFloat32(base + 12, true);
    const by = view.getFloat32(base + 16, true);
    const cx = view.getFloat32(base + 24, true);
    const cy = view.getFloat32(base + 28, true);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (nz < 0) down += 1;
    else if (nz > 0) up += 1;
  }
  return { down, up };
}

describe('reference description', () => {
  it.each(referenceLevels.faces)('$project matches the reference text except Actual Thickness', (face) => {
    const reference = fixtureText(face.describe);
    const stops = referenceStops();
    const written = formatDetails({
      projectName: face.project,
      widthMm: face.widthMm,
      heightMm: face.heightMm,
      settings: SETTINGS,
      stops,
      actualThicknessMm: face.actual,
    });
    expect(written).toBe(reference);
    const generated = formatDetails({
      projectName: face.project,
      widthMm: face.widthMm,
      heightMm: face.heightMm,
      settings: SETTINGS,
      stops,
      actualThicknessMm: printTopMm(SETTINGS),
    });
    expect(printTopMm(SETTINGS)).toBeCloseTo(2.01, 5);
    expect(generated).toBe(reference.replace(String(face.actual), '2.01'));
  });

  it.each(referenceLevels.faces)('$project parses and round-trips the new layout', (face) => {
    const reference = fixtureText(face.describe);
    const parsed = parsePrintDescription(reference);
    expect(parsed.projectName).toBe(face.project);
    expect(parsed.layerHeightMm).toBe(0.04);
    expect(parsed.baseLayerMm).toBe(0.09);
    expect(parsed.widthMm).toBe(face.widthMm);
    expect(parsed.heightMm).toBe(face.heightMm);
    expect(parsed.minDepthMm).toBe(0.25);
    expect(parsed.maxDepthMm).toBeCloseTo(2.01, 5);
    expect(parsed.actualDepthMm).toBe(face.actual);
    expect(parsed.startShortName).toBe('Black');
    expect(parsed.filaments.map((filament) => filament.sourceName)).toEqual([
      'PETG JAYO Black',
      'PLA BambuLab Matte Dark Brown',
      'PLA BambuLab Basic Blue',
      'PLA BambuLab Matte Lilac Purple',
      'PLA BambuLab Basic Beige',
      'PLA Hatchbox Pink',
      'PLA BambuLab Basic Jade White',
    ]);
    expect(parsed.filaments.map((filament) => filament.libraryId)).toEqual(LIBRARY);
    expect(parsed.filaments.map((filament) => filament.td)).toEqual(STACK.map((row) => row[4]));
    expect(parsed.filaments.map((filament) => filament.endLayer)).toEqual([2, 5, 12, 17, 34, 38, 49]);
    expect(parsed.swaps.map((swap) => swap.endLayer)).toEqual([2, 5, 12, 17, 34, 38]);

    const generated = formatDetails({
      projectName: face.project,
      widthMm: face.widthMm,
      heightMm: face.heightMm,
      settings: SETTINGS,
      stops: referenceStops(),
      actualThicknessMm: printTopMm(SETTINGS),
    });
    const roundTrip = parsePrintDescription(generated);
    expect(roundTrip.projectName).toBe(parsed.projectName);
    expect(roundTrip.widthMm).toBe(parsed.widthMm);
    expect(roundTrip.heightMm).toBe(parsed.heightMm);
    expect(roundTrip.minDepthMm).toBe(parsed.minDepthMm);
    expect(roundTrip.maxDepthMm).toBeCloseTo(2.01, 5);
    expect(roundTrip.actualDepthMm).toBeCloseTo(2.01, 5);
    expect(roundTrip.swaps).toEqual(parsed.swaps);
    expect(roundTrip.filaments.map((filament) => filament.libraryId)).toEqual(LIBRARY);
    expect(roundTrip.filaments.map((filament) => filament.endLayer)).toEqual(parsed.filaments.map((filament) => filament.endLayer));
  });

  it('refuses a filament that is not in the library map', () => {
    const text = fixtureText('ex1-right-1-p02.txt').replace('PETG JAYO Black', 'PLA Unknown Copper');
    expect(() => parsePrintDescription(text)).toThrow(/No library filament/);
  });
});

describe('reference mesh', () => {
  it('tops a 0.2 mm plate at 2.01 mm, sits on the corner, and points the back down', () => {
    const width = 8;
    const height = 8;
    const rgba = new Uint8Array(width * height * 4);
    for (let index = 0; index < width * height; index += 1) {
      const value = index % width < width / 2 ? 0 : 255;
      rgba[index * 4] = value;
      rgba[index * 4 + 1] = value;
      rgba[index * 4 + 2] = value;
      rgba[index * 4 + 3] = 255;
    }
    const settings = { ...profileSettings(), height: 2, stops: referenceStops() };
    const png = new PNG({ width, height });
    Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).copy(png.data);
    const mesh = renderFaceMesh(new Uint8Array(PNG.sync.write(png)), settings);
    expect(printTopMm(settings)).toBeCloseTo(2.01, 5);
    expect(mesh.actualDepthMm).toBeCloseTo(2.01, 5);
    const bounds = stlBounds(mesh.stl);
    expect(bounds.min[0]).toBeCloseTo(0, 4);
    expect(bounds.min[1]).toBeCloseTo(0, 4);
    expect(bounds.max[0]).toBeCloseTo(mesh.widthMm, 4);
    expect(bounds.max[1]).toBeCloseTo(mesh.heightMm, 4);
    expect(bounds.max[2]).toBeCloseTo(2.01, 3);
    const bottom = bottomFacing(mesh.stl);
    expect(bottom.up).toBe(0);
    expect(bottom.down).toBe(2 * (mesh.cols + mesh.rows));
  });

  it.each(referenceLevels.faces)('$project matches the reference height sample, origin, and back', (face) => {
    const image = new Uint8Array(readFileSync(new URL(face.image, images)));
    const mesh = renderFaceMesh(image, { ...profileSettings(), stops: referenceStops() });
    expect(mesh.cols).toBe(face.cols);
    expect(mesh.rows).toBe(face.rows);
    expect(mesh.widthMm).toBeCloseTo(face.plateWidthMm, 5);
    expect(mesh.heightMm).toBeCloseTo(face.plateHeightMm, 5);
    expect(mesh.actualDepthMm).toBeCloseTo(2.01, 5);
    const bounds = stlBounds(mesh.stl);
    expect(bounds.min[0]).toBeCloseTo(0, 3);
    expect(bounds.min[1]).toBeCloseTo(0, 3);
    expect(bounds.max[2]).toBeCloseTo(2.01, 3);
    const bottom = bottomFacing(mesh.stl);
    expect(bottom.up).toBe(0);
    expect(bottom.down).toBe(2 * (mesh.cols + mesh.rows));

    const levels = Buffer.from(face.levels, 'base64');
    expect(levels.length).toBe(face.is.length * face.js.length);
    const heights = rasterizeStlHeights(mesh.stl, mesh.cols, mesh.rows, mesh.widthMm, mesh.heightMm);
    const nx = mesh.cols + 1;
    let exact = 0;
    let withinLayer = 0;
    for (let jn = 0; jn < face.js.length; jn += 1) {
      for (let inn = 0; inn < face.is.length; inn += 1) {
        const ours = heights[face.js[jn] * nx + face.is[inn]];
        const ourLevel = Math.round((ours - referenceLevels.minMm) / referenceLevels.stepMm);
        const delta = Math.abs(ourLevel - levels[jn * face.is.length + inn]);
        if (delta === 0) exact += 1;
        if (delta <= 1) withinLayer += 1;
      }
    }
    expect(exact / levels.length).toBeGreaterThanOrEqual(0.99);
    expect(withinLayer).toBe(levels.length);
  });
});
