// Zooming and panning one picture in a stage, shared by the single-photo view and Develop. The picture is laid out once at
// the size that fits; everything else is one transform on the GPU, written at most once per screen refresh.

/** @typedef {{ width: number, height: number }} Size */
/** @typedef {{ scale: number, x: number, y: number }} View scale 1 is 100 % (one picture pixel on one screen pixel); x, y is the point of the picture (0 to 1) in the centre of the stage */

export const MAX_SCALE = 4;
const STEP = 1.5;
const GLIDE_MS = 180;
const REST_MS = 150;
const DRAG_FROM_PX = 4; // less than this is a click
const MAX_WHEEL = 50; // one notch of a mouse wheel counts more than 100

// ---- Maths -------------------------------------------------------------------------------------------------------

/** @param {Size} room @param {Size} size the picture at 100 % @param {number} margin left free in both directions */
export const fitScale = (room, size, margin = 0) => Math.max(0.01, Math.min((room.width - margin) / size.width, (room.height - margin) / size.height));

export const limitScale = (scale, fit) => Math.max(fit, Math.min(Math.max(fit, MAX_SCALE), scale));

/** The pinch gesture arrives as a wheel movement of -100 * ln(factor), so the picture stays exactly under the fingers. */
export const wheelFactor = (deltaY) => Math.exp(-Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, deltaY)) / 100);

/** Changes the scale and keeps what is under `offset` (pixels from the centre of the stage) where it is. @returns {View} */
export const zoomAt = ({ scale: from, x, y }, scale, offset, size) => ({
  scale,
  x: x + (offset.x / size.width) * (1 / from - 1 / scale),
  y: y + (offset.y / size.height) * (1 / from - 1 / scale),
});

/** No empty space beside a picture that is larger than the stage; a smaller one is centred. @returns {View} */
export function clampView({ scale, x, y }, room, size) {
  const hold = (centre, length, space) => {
    if (length <= space) return 0.5;
    const half = space / 2 / length;
    return Math.max(half, Math.min(1 - half, centre));
  };
  return { scale, x: hold(x, size.width * scale, room.width), y: hold(y, size.height * scale, room.height) };
}

/** On the way from one view to another, k from 0 to 1. A point that both show in the same place stays there. @returns {View} */
export function between(a, b, k) {
  const scale = a.scale * (b.scale / a.scale) ** k;
  const part = Math.abs(b.scale / a.scale - 1) < 1e-6 ? k : (1 / scale - 1 / a.scale) / (1 / b.scale - 1 / a.scale);
  return { scale, x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
}

/** One key press. Never skips 100 %. */
export function stepScale(scale, direction) {
  const next = scale * STEP ** direction;
  return (scale - 1) * (next - 1) < -1e-9 ? 1 : next;
}

// ---- Control -----------------------------------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {HTMLElement} options.stage gets the classes `zoomed` and `dragging`
 * @param {HTMLElement} options.frame holds the picture, at the top left of the stage
 * @param {number} [options.margin] around the picture that fits
 * @param {() => boolean} [options.isOn] whether there is something to zoom
 * @param {(isMoving: boolean) => void} options.onDraw after every change, and once more when it has come to rest
 * @param {(event: PointerEvent) => void} options.onClick pressed and released without dragging
 * @param {(event: PointerEvent) => void} [options.onPress] pressed or dragged while the whole picture is visible
 */
export function createZoom({ stage, frame, margin = 0, isOn = () => true, onDraw, onClick, onPress }) {
  let room = { left: 0, top: 0, width: 0, height: 0 };
  let size = null;
  let base = null; // the frame as it is laid out
  let fit = 1;
  let view = null; // null while the picture fits
  let glide = null; // { from, to, start }: a short animation
  let last = { x: 0.5, y: 0.5 }; // where it was zoomed in before
  let drawing = 0;
  let resting = 0;
  let isMoving = false;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  frame.style.transformOrigin = '0 0';

  const now = () => view || { scale: fit, x: 0.5, y: 0.5 };
  const isZoomed = () => (glide ? glide.to.scale > fit : Boolean(view));
  const offsetOf = (event) => ({ x: event.clientX - room.left - room.width / 2, y: event.clientY - room.top - room.height / 2 });
  const setView = (next) => { view = next.scale > fit * 1.0001 ? clampView(next, room, size) : null; };

  function draw() {
    cancelAnimationFrame(drawing);
    drawing = 0;
    if (!size) return;
    if (glide) {
      const k = Math.max(0, Math.min(1, (performance.now() - glide.start) / GLIDE_MS));
      setView(between(glide.from, glide.to, 1 - (1 - k) ** 3));
      if (k === 1) glide = null;
      else move();
    }
    const { scale, x, y } = now();
    const width = size.width * scale;
    const height = size.height * scale;
    // At rest on whole screen pixels, otherwise 100 % would be slightly soft.
    const place = (value) => (isMoving ? value : Math.round(value * devicePixelRatio) / devicePixelRatio);
    const [left, top] = [place(room.width / 2 - x * width), place(room.height / 2 - y * height)];
    const enlarged = view ? ` scale(${width / base.width}, ${height / base.height})` : '';
    frame.style.transform = `translate3d(${left}px, ${top}px, 0)${enlarged}`;
    stage.classList.toggle('zoomed', isZoomed());
    onDraw(isMoving);
  }

  /** Draws with the next screen refresh. While moving, the browser enlarges what it has; at rest it draws a sharp picture. */
  function move() {
    if (!isMoving) frame.classList.add('moving');
    isMoving = true;
    clearTimeout(resting);
    resting = setTimeout(rest, REST_MS);
    drawing ||= requestAnimationFrame(draw);
  }

  function rest() {
    isMoving = false;
    frame.classList.remove('moving');
    draw();
  }

  function glideTo(next) {
    const to = clampView(next, room, size);
    if (calm.matches) setView(to);
    else glide = { from: now(), to, start: performance.now() };
    move();
  }

  function toFit() {
    if (!size || !isZoomed()) return;
    if (view) last = { x: view.x, y: view.y };
    glideTo({ scale: fit, x: 0.5, y: 0.5 });
  }

  // Not passive: a pinch must not reach the page, and the page is not to scroll instead of the picture.
  stage.addEventListener('wheel', (event) => {
    if (!size || !isOn()) return;
    const isPinch = event.ctrlKey || event.metaKey;
    if (!isPinch && !view) return;
    event.preventDefault();
    if (!isPinch && glide) return; // the scrolling still runs out
    glide = null;
    const from = now();
    if (isPinch) setView(zoomAt(from, limitScale(from.scale * wheelFactor(event.deltaY), fit), offsetOf(event), size));
    else setView({ ...from, x: from.x + event.deltaX / size.width / from.scale, y: from.y + event.deltaY / size.height / from.scale });
    move();
  }, { passive: false });

  frame.addEventListener('pointerdown', (press) => {
    if (press.button !== 0 || !size || !isOn()) return;
    glide = null;
    const from = view;
    let isDragged = false;
    frame.setPointerCapture(press.pointerId);
    if (!from) onPress?.(press);
    const drag = (event) => {
      const [dx, dy] = [event.clientX - press.clientX, event.clientY - press.clientY];
      if (!isDragged && Math.hypot(dx, dy) < DRAG_FROM_PX) return;
      isDragged = true;
      if (!from) return onPress?.(event);
      stage.classList.add('dragging');
      setView({ ...from, x: from.x - dx / size.width / from.scale, y: from.y - dy / size.height / from.scale });
      move();
    };
    const finish = (event) => {
      frame.removeEventListener('pointermove', drag);
      frame.removeEventListener('pointerup', finish);
      frame.removeEventListener('pointercancel', finish);
      stage.classList.remove('dragging');
      if (!isDragged && event.type === 'pointerup') onClick(event);
    };
    frame.addEventListener('pointermove', drag);
    frame.addEventListener('pointerup', finish);
    frame.addEventListener('pointercancel', finish);
  });

  return {
    isZoomed,
    toFit,
    scale: () => now().scale,
    /** To the whole picture without animation, for another photo. */
    reset() {
      view = glide = null;
      last = { x: 0.5, y: 0.5 };
    },
    /** The picture or the stage has another size. The part shown stays. @param {Size} next the picture at 100 % */
    resize(next) {
      const { left, top, width, height } = stage.getBoundingClientRect();
      const known = size && [[size.width, next.width], [size.height, next.height], [room.width, width], [room.height, height]].every(([a, b]) => a === b);
      room = { left, top, width, height };
      if (!known) {
        if (glide) setView(glide.to);
        glide = null;
        size = next;
        fit = fitScale(room, size, margin);
        if (view) setView(view);
        base = { width: Math.round(size.width * fit), height: Math.round(size.height * fit) };
        Object.assign(frame.style, { width: `${base.width}px`, height: `${base.height}px` });
      }
      draw();
    },
    /** Between the whole picture and 100 %, there at the point of the event or where it was before. */
    toggle(event) {
      if (!size || !isOn()) return;
      if (isZoomed()) return toFit();
      const scale = fit < 0.95 ? 1 : fit * 2; // a small photo already fits at 100 %
      glideTo(event ? zoomAt(now(), scale, offsetOf(event), size) : { ...last, scale });
    },
    /** @param {1 | -1} direction */
    step(direction) {
      if (!size || !isOn()) return;
      const from = glide?.to || now();
      const scale = limitScale(stepScale(from.scale, direction), fit);
      if (scale === fit) toFit();
      else glideTo({ ...from, scale });
    },
    /** @returns {boolean} whether the key was used */
    key(key) {
      if (key === '0') this.toFit();
      else if (key === '+' || key === '=') this.step(1); // '=' is the plus key without Shift
      else if (key === '-') this.step(-1);
      else return false;
      return true;
    },
    /** @returns {{ x: number, y: number }} the point of the picture (0 to 1) under the pointer */
    pointAt(event) {
      const { scale, x, y } = now();
      const offset = offsetOf(event);
      return { x: x + offset.x / size.width / scale, y: y + offset.y / size.height / scale };
    },
    /** Where a part of the picture (0 to 1) is on the stage, in pixels; null before there is a picture. */
    boxOf(part) {
      if (!size) return null;
      const { scale, x, y } = now();
      const [width, height] = [size.width * scale, size.height * scale];
      return { left: room.width / 2 + (part.x - x) * width, top: room.height / 2 + (part.y - y) * height, width: part.width * width, height: part.height * height };
    },
  };
}
