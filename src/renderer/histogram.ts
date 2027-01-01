// The histogram of the picture on the stage: how its brightness and its three colours are spread, dark at the left.
import { h } from './dom.js';
import { t } from './i18n.js';

const BINS = 256;
const [WIDTH, HEIGHT] = [512, 144]; // drawn at twice the size it is shown
const SAMPLE = 320; // the long side of the copy that is counted
const CURVES: [channel: number, colour: string][] = [[0, 'rgb(230 70 70 / 80%)'], [1, 'rgb(70 200 90 / 80%)'], [2, 'rgb(80 120 240 / 80%)']];

/** @returns per channel (red, green, blue, brightness) how many pixels have each value */
export function countLevels(pixels: Uint8ClampedArray): Uint32Array[] {
  const counts = [0, 1, 2, 3].map(() => new Uint32Array(BINS));
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    counts[0]![r]!++;
    counts[1]![g]!++;
    counts[2]![b]!++;
    counts[3]![Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]!++;
  }
  return counts;
}

/** The height everything is measured against: the highest bar, without pure black and white, which would flatten the rest. */
export const peakOf = (counts: Uint32Array[]) => Math.max(1, ...counts.flatMap((c) => [...c.subarray(1, BINS - 1)]));

export function createHistogram() {
  const canvas: HTMLCanvasElement = h('canvas.histogram', { width: WIDTH, height: HEIGHT, role: 'img', aria: t('histogram'), title: t('histogramHint') });
  const pen = canvas.getContext('2d')!;
  let shown = '';

  function curve(counts: Uint32Array, peak: number, colour: string) {
    pen.beginPath();
    pen.moveTo(0, HEIGHT);
    for (let i = 0; i < BINS; i++) pen.lineTo((i / (BINS - 1)) * WIDTH, HEIGHT - Math.min(1, counts[i]! / peak) * (HEIGHT - 4));
    pen.lineTo(WIDTH, HEIGHT);
    pen.fillStyle = colour;
    pen.fill();
  }

  function clear() {
    shown = '';
    pen.clearRect(0, 0, WIDTH, HEIGHT);
    canvas.classList.add('empty');
  }

  /** Counts the picture behind this address. Another call in the meantime wins. */
  async function show(src: string) {
    if (src === shown) return;
    shown = src;
    const img = new Image();
    img.crossOrigin = 'anonymous'; // the page may read its own pictures, see protocol.ts
    img.src = src;
    try {
      await img.decode();
      if (shown !== src) return;
      const scale = Math.min(1, SAMPLE / Math.max(img.naturalWidth, img.naturalHeight));
      const copy = new OffscreenCanvas(Math.max(1, Math.round(img.naturalWidth * scale)), Math.max(1, Math.round(img.naturalHeight * scale)));
      const copyPen = copy.getContext('2d', { willReadFrequently: true })!;
      copyPen.drawImage(img, 0, 0, copy.width, copy.height);
      const counts = countLevels(copyPen.getImageData(0, 0, copy.width, copy.height).data);
      const peak = peakOf(counts);
      pen.clearRect(0, 0, WIDTH, HEIGHT);
      pen.globalCompositeOperation = 'source-over';
      curve(counts[3]!, peak, 'rgb(150 150 150 / 55%)');
      pen.globalCompositeOperation = 'lighter'; // where the colours meet it gets white
      for (const [channel, colour] of CURVES) curve(counts[channel]!, peak, colour);
      canvas.classList.remove('empty');
    } catch {
      if (shown === src) clear();
    }
  }

  clear();
  return { element: canvas, show, clear };
}
