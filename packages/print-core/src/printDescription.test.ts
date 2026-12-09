import { readFileSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { formatDetails, hexToRgb, layerTopMm, printTopMm, type CoreStop } from './colourCore';
import { parsePrintDescription, settingsFromPrintDescription } from './printDescription';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

const SWAP_LAYERS = [
  { layer: 2, depth: 0.13, to: 'Dark Brown' },
  { layer: 5, depth: 0.25, to: 'Blue' },
  { layer: 12, depth: 0.53, to: 'Lilac Purple' },
  { layer: 17, depth: 0.73, to: 'Beige' },
  { layer: 34, depth: 1.41, to: 'Pink' },
  { layer: 38, depth: 1.57, to: 'Jade White' },
];

const LIBRARY = [
  ['elegoo-pla-black', 'Elegoo PLA Black', 0.3],
  ['polyterra-pla-wood-brown', 'Polyterra PLA Wood Brown', 2],
  ['elegoo-pla-dark-blue', 'Elegoo PLA Dark Blue', 4],
  ['elegoo-matte-pla-lavender-purple', 'Elegoo Matte PLA Lavender Purple', 2],
  ['elegoo-pla-beige', 'Elegoo PLA Beige', 8],
  ['elegoo-matte-pla-sakura-pink', 'Elegoo Matte PLA Sakura Pink', 12],
  ['deeplee-matte-white', 'Deeplee Matte White', 5],
] as const;

function expectExample(text: string, project: string, width: number, actual = 2, maxDepth = 2) {
  const parsed = parsePrintDescription(text);
  expect(parsed.projectName).toBe(project);
  expect(parsed.layerHeightMm).toBe(0.04);
  expect(parsed.baseLayerMm).toBe(0.09);
  expect(parsed.widthMm).toBe(width);
  expect(parsed.heightMm).toBe(105.45);
  expect(parsed.minDepthMm).toBe(0.25);
  expect(parsed.maxDepthMm).toBe(maxDepth);
  expect(parsed.actualDepthMm).toBe(actual);
  expect(parsed.startShortName).toBe('Black');
  expect(parsed.filaments.map((filament) => filament.libraryId)).toEqual(LIBRARY.map((row) => row[0]));
  expect(parsed.filaments.map((filament) => filament.libraryName)).toEqual(LIBRARY.map((row) => row[1]));
  expect(parsed.filaments.map((filament) => filament.td)).toEqual(LIBRARY.map((row) => row[2]));
  expect(parsed.swaps).toEqual(SWAP_LAYERS.map((swap) => ({
    endLayer: swap.layer,
    depthMm: swap.depth,
    toShortName: swap.to,
  })));
  const settings = { layerHeight: 0.04, baseLayerHeight: 0.09 };
  for (const swap of parsed.swaps) {
    expect(layerTopMm(swap.endLayer, settings)).toBeCloseTo(swap.depthMm, 2);
  }
  expect(parsed.filaments.map((filament) => filament.endLayer)).toEqual([2, 5, 12, 17, 34, 38, 49]);
  const render = settingsFromPrintDescription(text);
  expect(render.detailSize).toBe(0.1);
  expect(render.stops.map((stop) => stop.endLayer)).toEqual([2, 5, 12, 17, 34, 38, 49]);
  expect(render.stops[0]?.filament.td).toBe(0.3);
  expect(render.stops[6]?.filament.name).toBe('Deeplee Matte White');
}

describe('print settings description', () => {
  it('reads the left face and maps every filament onto the shop library', () => {
    expectExample(fixture('left-3.txt'), 'Left-3.hfp', 94.8);
  });

  it('reads the right face from the same stack', () => {
    expectExample(fixture('right-1.txt'), 'Right-1.hfp', 94.8);
  });

  it('reads the back face at 82.6 mm wide', () => {
    expectExample(fixture('back-2.txt'), 'Back-2.hfp', 82.6);
  });

  it('reads the newer description layout, including the hex colour and fractional thickness', () => {
    expectExample(fixture('ex1-right-1-p02.txt'), 'ex1-right-1-p02.hfp', 94.8, 2.00949, 2.01);
    expectExample(fixture('ex2-back-2-p02.txt'), 'ex2-back-2-p02.hfp', 82.55, 2.00941, 2.01);
  });

  it('refuses a filament that is not in the library map', () => {
    const text = fixture('left-3.txt').replace('PETG JAYO Black', 'PLA Unknown Copper');
    expect(() => parsePrintDescription(text)).toThrow(/No library filament/);
  });

  it('writes the newer description, and the mesh peak prints 2.01 where the reference peak is slightly under', () => {
    const settings = { layerHeight: 0.04, baseLayerHeight: 0.09, minDepth: 0.25, maxDepth: 2 };
    const stack: Array<[string, string, string, string, number, number]> = [
      ['PETG', 'JAYO', 'Black', '#000000', 0.3, 2],
      ['PLA', 'BambuLab Matte', 'Dark Brown', '#7d6556', 2, 5],
      ['PLA', 'BambuLab Basic', 'Blue', '#000e5b', 4, 12],
      ['PLA', 'BambuLab Matte', 'Lilac Purple', '#ae96d4', 2, 17],
      ['PLA', 'BambuLab Basic', 'Beige', '#e7ceb5', 8, 34],
      ['PLA', 'Hatchbox', 'Pink', '#ff81ba', 12, 38],
      ['PLA', 'BambuLab Basic', 'Jade White', '#ffffff', 5, 49],
    ];
    const stops: CoreStop[] = stack.map(([type, brand, name, hex, td, endLayer]) => ({
      filament: { type, brand, name, td },
      rgb: hexToRgb(hex),
      endLayer,
    }));
    const cases = [
      ['ex1-right-1-p02.txt', 'ex1-right-1-p02.hfp', 94.8, 2.00949],
      ['ex2-back-2-p02.txt', 'ex2-back-2-p02.hfp', 82.55, 2.00941],
    ] as const;
    for (const [file, project, width, actual] of cases) {
      const reference = fixture(file);
      const written = formatDetails({
        projectName: project,
        widthMm: width,
        heightMm: 105.45,
        settings,
        stops,
        actualThicknessMm: actual,
      });
      expect(written).toBe(reference);
      const generated = formatDetails({
        projectName: project,
        widthMm: width,
        heightMm: 105.45,
        settings,
        stops,
        actualThicknessMm: printTopMm(settings),
      });
      expect(generated).toBe(reference.replace(String(actual), '2.01'));
    }
  });
});
