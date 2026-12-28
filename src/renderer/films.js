// Film canisters: a generic 35 mm cartridge, drawn here, with colours of its own for every film simulation. A file
// assets/films/<film-id>.png replaces the drawing.
import { filmById } from '../core/look.mjs';

const NS = 'http://www.w3.org/2000/svg';
/** body, second colour, text; motif: how the label is printed; lines: the name as it fits on the label */
const DESIGNS = {
  provia: { body: '#2c5aa8', second: '#f0c75e', text: '#fdf6e3', motif: 'horizon', lines: ['PROVIA'] },
  velvia: { body: '#b81f4a', second: '#ff8a3c', text: '#fff3e6', motif: 'sun', lines: ['VELVIA'] },
  astia: { body: '#e9b9a8', second: '#c9707a', text: '#4c2230', motif: 'waves', lines: ['ASTIA'] },
  'classic-chrome': { body: '#59656e', second: '#c56a3d', text: '#f3ece0', motif: 'bars', lines: ['CLASSIC', 'CHROME'] },
  'reala-ace': { body: '#5b4a9e', second: '#b9a7ef', text: '#f7f3ff', motif: 'rings', lines: ['REALA', 'ACE'] },
  'pro-neg-hi': { body: '#d58a24', second: '#2a1c10', text: '#1d130a', motif: 'diagonal', lines: ['PRO NEG', 'HI'] },
  'pro-neg-std': { body: '#c9b48c', second: '#8a6a45', text: '#35261a', motif: 'diagonal', lines: ['PRO NEG', 'STD'] },
  'classic-neg': { body: '#a8452f', second: '#5fb0ad', text: '#fbeedd', motif: 'bars', lines: ['CLASSIC', 'NEG'] },
  'nostalgic-neg': { body: '#c2902c', second: '#7a3b1e', text: '#2e1808', motif: 'sun', lines: ['NOSTALGIC', 'NEG'] },
  eterna: { body: '#1f3f52', second: '#86b3c0', text: '#e4eff2', motif: 'horizon', lines: ['ETERNA'] },
  'eterna-bleach-bypass': { body: '#a7abad', second: '#4a4f54', text: '#1c1f22', motif: 'waves', lines: ['ETERNA', 'BLEACH BYPASS'] },
  acros: { body: '#1b1b1d', second: '#f1f1f1', text: '#f5f5f5', motif: 'rings', lines: ['ACROS'] },
};
const UNKNOWN = { body: '#4a4a4a', second: '#6b6b6b', text: '#d0d0d0', motif: 'bars', lines: ['35 MM'] };

let artwork = new Set();
let nextId = 0;
export const setArtwork = (ids) => { artwork = new Set(ids); };
/** The main colour of a film, for accents. */
export const filmColour = (id) => (DESIGNS[id] || UNKNOWN).body;

function el(name, attributes, ...children) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children.filter(Boolean));
  return node;
}

const MOTIFS = {
  horizon: (c) => [el('rect', { x: 14, y: 74, width: 84, height: 5, fill: c }), el('rect', { x: 14, y: 83, width: 84, height: 3, fill: c }), el('rect', { x: 14, y: 90, width: 84, height: 1.5, fill: c })],
  sun: (c) => [el('circle', { cx: 56, cy: 108, r: 30, fill: c }), el('circle', { cx: 56, cy: 108, r: 21, fill: 'none', stroke: 'rgba(0,0,0,.18)', 'stroke-width': 2 })],
  waves: (c) => [0, 8, 16].map((y) => el('path', { d: `M14 ${80 + y}q10.5-7 21 0t21 0 21 0 21 0`, fill: 'none', stroke: c, 'stroke-width': 3.2 })),
  bars: (c) => [el('rect', { x: 14, y: 77, width: 84, height: 13, fill: c }), el('rect', { x: 14, y: 93, width: 84, height: 3, fill: c })],
  rings: (c) => [22, 15, 8].map((r) => el('circle', { cx: 80, cy: 88, r, fill: 'none', stroke: c, 'stroke-width': 3 })),
  diagonal: (c) => [0, 1, 2].map((i) => el('path', { d: `M${34 + i * 22} 104l26-32h10l-26 32z`, fill: c })),
};

/**
 * @param {string | null} filmId @param {{ leader?: boolean }} [options] leader: with a piece of film sticking out
 * @returns {Element} an image without text for screen readers; the name always stands next to it
 */
export function canister(filmId, { leader = false } = {}) {
  if (artwork.has(filmId)) {
    const img = document.createElement('img');
    Object.assign(img, { src: `../../assets/films/${filmId}.png`, alt: '', draggable: false, className: 'canister' });
    return img;
  }
  const design = DESIGNS[filmId] || UNKNOWN;
  const id = `film-${nextId++}`;
  const url = (name) => `url(#${id}-${name})`;
  const stops = (list) => list.map(([offset, colour]) => el('stop', { offset, 'stop-color': colour }));
  const width = leader ? 190 : 112;
  const longest = Math.max(...design.lines.map((l) => l.length));
  const size = Math.min(17, 112 / longest);
  const text = design.lines.map((line, i) => el('text', {
    x: 21, y: 44 + i * (size + 3) + (design.lines.length === 1 ? 7 : 0), fill: design.text, 'font-size': line.length > 10 ? 8.6 : size, 'font-weight': 800, 'letter-spacing': 0.4,
    'font-family': "'Avenir Next Condensed', 'Futura', 'Segoe UI', sans-serif",
  }, line));
  return el('svg', { viewBox: `0 0 ${width} 130`, class: 'canister', 'aria-hidden': 'true' },
    el('defs', {},
      el('linearGradient', { id: `${id}-metal` }, ...stops([[0, '#3a3a3c'], [0.18, '#c9c9cc'], [0.34, '#f3f3f3'], [0.6, '#8d8d92'], [1, '#2b2b2d']])),
      el('linearGradient', { id: `${id}-round` }, ...stops([[0, 'rgba(0,0,0,.55)'], [0.2, 'rgba(0,0,0,.05)'], [0.34, 'rgba(255,255,255,.28)'], [0.5, 'rgba(255,255,255,0)'], [1, 'rgba(0,0,0,.6)']])),
      el('clipPath', { id: `${id}-label` }, el('rect', { x: 14, y: 22, width: 84, height: 90 }))),
    leader && el('path', { d: 'M96 26H176q8 0 8 8V84q0 8-8 8H150q-6 0-8 7-2 9-10 9H96z', fill: '#4b3a33' }),
    leader && el('path', { d: 'M96 26H176q8 0 8 8V40H96z', fill: '#5a473e', opacity: 0.6 }),
    ...(leader ? [0, 1, 2, 3, 4, 5, 6].map((i) => el('rect', { x: 108 + i * 10.5, y: 31, width: 5.5, height: 7, rx: 1.4, fill: '#161616' })) : []),
    ...(leader ? [0, 1, 2].map((i) => el('rect', { x: 108 + i * 10.5, y: 95, width: 5.5, height: 7, rx: 1.4, fill: '#161616' })) : []),
    el('rect', { x: 44, y: 2, width: 24, height: 14, rx: 2, fill: url('metal') }),
    el('rect', { x: 8, y: 12, width: 96, height: 12, rx: 3.5, fill: url('metal') }),
    el('rect', { x: 14, y: 22, width: 84, height: 90, fill: design.body }),
    el('g', { 'clip-path': url('label') }, ...MOTIFS[design.motif](design.second)),
    el('rect', { x: 14, y: 22, width: 84, height: 90, fill: url('round') }),
    ...text,
    el('rect', { x: 96, y: 22, width: 8, height: 90, rx: 1.5, fill: '#121212' }),
    el('rect', { x: 8, y: 110, width: 96, height: 12, rx: 3.5, fill: url('metal') }),
    el('rect', { x: 46, y: 120, width: 20, height: 7, rx: 2, fill: url('metal') }));
}

export const filmLabel = (id) => filmById(id)?.label ?? id;
