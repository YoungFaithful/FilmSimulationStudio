// Film canisters: a generic 35 mm cartridge, drawn here, with colours of its own for every film simulation. A file
// assets/films/<film-id>.webp replaces the drawing.
import { filmById, type FilmId } from '../core/look.mjs';

const NS = 'http://www.w3.org/2000/svg';
/** Body, second colour, text; motif: how the label is printed; then the name in the lines that fit on the label. */
type Motif = 'horizon' | 'sun' | 'waves' | 'bars' | 'rings' | 'diagonal';
type Design = [body: string, second: string, text: string, motif: Motif, ...lines: string[]];
const DESIGNS: Record<FilmId, Design> = {
  provia: ['#2c5aa8', '#f0c75e', '#fdf6e3', 'horizon', 'PROVIA'],
  velvia: ['#b81f4a', '#ff8a3c', '#fff3e6', 'sun', 'VELVIA'],
  astia: ['#b795c6', '#c9707a', '#4c2230', 'waves', 'ASTIA'],
  'classic-chrome': ['#59656e', '#c56a3d', '#f3ece0', 'bars', 'CLASSIC', 'CHROME'],
  'reala-ace': ['#2f7fa6', '#a8dcf0', '#f3fbff', 'rings', 'REALA', 'ACE'],
  'pro-neg-hi': ['#d58a24', '#2a1c10', '#1d130a', 'diagonal', 'PRO NEG', 'HI'],
  'pro-neg-std': ['#c9b48c', '#8a6a45', '#35261a', 'diagonal', 'PRO NEG', 'STD'],
  'classic-neg': ['#a8452f', '#5fb0ad', '#fbeedd', 'bars', 'CLASSIC', 'NEG'],
  'nostalgic-neg': ['#c2902c', '#7a3b1e', '#2e1808', 'sun', 'NOSTALGIC', 'NEG'],
  eterna: ['#1f3f52', '#86b3c0', '#e4eff2', 'horizon', 'ETERNA'],
  'eterna-bleach-bypass': ['#a7abad', '#4a4f54', '#1c1f22', 'waves', 'ETERNA', 'BLEACH BYPASS'],
  acros: ['#1b1b1d', '#f1f1f1', '#f5f5f5', 'rings', 'ACROS'],
};
const UNKNOWN: Design = ['#4a4a4a', '#6b6b6b', '#d0d0d0', 'bars', '35 MM'];

let artwork = new Set<string | null>();
let nextId = 0;
export const setArtwork = (ids: string[]) => { artwork = new Set(ids); };
/** The main colour of a film, for accents. */
export const filmColour = (id: string) => (DESIGNS[id as FilmId] || UNKNOWN)[0];

function el(name: string, attributes: Record<string, string | number>, ...children: (Node | string)[]) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value as string);
  node.append(...children);
  return node;
}

const rect = (x: number, y: number, width: number, height: number, fill: string, rx = 0) => el('rect', { x, y, width, height, fill, rx });
const ring = (cx: number, cy: number, r: number, stroke: string, width: number) => el('circle', { cx, cy, r, fill: 'none', stroke, 'stroke-width': width });
const label = (fill: string) => rect(14, 22, 84, 90, fill);
const bands = (...rows: [y: number, height: number][]) => (c: string) => rows.map(([y, height]) => rect(14, y, 84, height, c));
const holes = (count: number, y: number) => Array.from({ length: count }, (_, i) => rect(108 + i * 10.5, y, 5.5, 7, '#161616', 1.4));

const MOTIFS: Record<Motif, (colour: string) => Element[]> = {
  horizon: bands([74, 5], [83, 3], [90, 1.5]),
  sun: (c) => [el('circle', { cx: 56, cy: 108, r: 30, fill: c }), ring(56, 108, 21, 'rgba(0,0,0,.18)', 2)],
  waves: (c) => [0, 8, 16].map((y) => el('path', { d: `M14 ${80 + y}q10.5-7 21 0t21 0 21 0 21 0`, fill: 'none', stroke: c, 'stroke-width': 3.2 })),
  bars: bands([77, 13], [93, 3]),
  rings: (c) => [22, 15, 8].map((r) => ring(80, 88, r, c, 3)),
  diagonal: (c) => [0, 1, 2].map((i) => el('path', { d: `M${34 + i * 22} 104l26-32h10l-26 32z`, fill: c })),
};

/**
 * @param options leader: with a piece of film sticking out
 * @returns an image without text for screen readers; the name always stands next to it
 */
export function canister(filmId: string | null, { leader = false }: { leader?: boolean } = {}): Element {
  if (artwork.has(filmId)) {
    const img = document.createElement('img');
    Object.assign(img, { src: `../../../assets/films/${filmId}.webp`, alt: '', draggable: false, className: 'canister' });
    return img;
  }
  const [body, second, ink, motif, ...lines] = DESIGNS[filmId as FilmId] || UNKNOWN;
  const id = `film-${nextId++}`;
  const url = (name: string) => `url(#${id}-${name})`;
  const gradient = (name: string, stops: [offset: number, colour: string][]) =>
    el('linearGradient', { id: `${id}-${name}` }, ...stops.map(([offset, colour]) => el('stop', { offset, 'stop-color': colour })));
  const size = Math.min(17, 112 / Math.max(...lines.map((l) => l.length)));
  const text = lines.map((line, i) => el('text', {
    x: 21, y: 44 + i * (size + 3) + (lines.length === 1 ? 7 : 0), fill: ink, 'font-size': line.length > 10 ? 8.6 : size, 'font-weight': 800, 'letter-spacing': 0.4,
    'font-family': "'Avenir Next Condensed', 'Futura', 'Segoe UI', sans-serif",
  }, line));
  const film = leader ? [
    el('path', { d: 'M96 26H176q8 0 8 8V84q0 8-8 8H150q-6 0-8 7-2 9-10 9H96z', fill: '#4b3a33' }),
    el('path', { d: 'M96 26H176q8 0 8 8V40H96z', fill: '#5a473e', opacity: 0.6 }),
    ...holes(7, 31), ...holes(3, 95),
  ] : [];
  return el('svg', { viewBox: `0 0 ${leader ? 190 : 112} 130`, class: 'canister', 'aria-hidden': 'true' },
    el('defs', {},
      gradient('metal', [[0, '#3a3a3c'], [0.18, '#c9c9cc'], [0.34, '#f3f3f3'], [0.6, '#8d8d92'], [1, '#2b2b2d']]),
      gradient('round', [[0, 'rgba(0,0,0,.55)'], [0.2, 'rgba(0,0,0,.05)'], [0.34, 'rgba(255,255,255,.28)'], [0.5, 'rgba(255,255,255,0)'], [1, 'rgba(0,0,0,.6)']]),
      el('clipPath', { id: `${id}-label` }, label('#000'))),
    ...film,
    rect(44, 2, 24, 14, url('metal'), 2),
    rect(8, 12, 96, 12, url('metal'), 3.5),
    label(body),
    el('g', { 'clip-path': url('label') }, ...MOTIFS[motif](second)),
    label(url('round')),
    ...text,
    rect(96, 22, 8, 90, '#121212', 1.5),
    rect(8, 110, 96, 12, url('metal'), 3.5),
    rect(46, 120, 20, 7, url('metal'), 2));
}

export const filmLabel = (id: string) => filmById(id)?.label ?? id;
