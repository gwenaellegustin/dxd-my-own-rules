import { Injectable } from '@angular/core';

/** A box with rounded corners, in window coordinates */
export interface LinkBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Corner radii: top left, top right, bottom right, bottom left */
  radii: [number, number, number, number];
}

/**
 * One end of a link. By default the shape joined is the border box of the element, cut out of
 * the link (the link never covers it). `box` gives another shape, e.g. the band of a page drawn
 * by a pseudo-element: grey like the link, it is not cut out, and only the position of the
 * element is watched (not its height).
 */
export interface LinkEnd {
  element: HTMLElement;
  box?: () => LinkBox;
}

export interface LinkOptions {
  /**
   * The link follows its ends when they move (a panel scrolled…) instead of breaking; it only
   * breaks when disconnected or when an end leaves the page
   */
  follow?: boolean;
}

type Phase = 'pending' | 'in' | 'shown' | 'out';

interface Link {
  key: string;
  /** The left end joins the link by its right side, the right end by its left side */
  ends: [LinkEnd, LinkEnd];
  follow: boolean;
  phase: Phase;
  /** Start of the phase (ms) */
  start: number;
  /** Progress when the link started to break */
  from: number;
  /** 0: no link, 1: fully joined */
  progress: number;
  stableFrames: number;
  /** Position (and size) of each end on the previous frame */
  last: number[] | null;
  /** Areas that cut each end (scrolling ancestors) */
  clips: [HTMLElement[], HTMLElement[]];
  /** Breaking, it goes into that end (its panel closing) */
  toward?: Side;
  path?: SVGPathElement;
  cut?: SVGPathElement;
  mask?: SVGMaskElement;
}

interface Shape {
  l: LinkBox;
  r: LinkBox;
  /** Visible part (top, bottom) of each end, in its panel */
  leftRange: [number, number];
  rightRange: [number, number];
  /** Where both ends are, visible */
  top: number;
  bottom: number;
}

type Point = [number, number];
type Side = 'left' | 'right';

const SVG = 'http://www.w3.org/2000/svg';
const DURATION_IN = 520;
const DURATION_OUT = 380;
/** Going into one end, as fast as its panel slides out (--transition-panel-out) */
const DURATION_AWAY = 200;
/** Frames the ends must stay in place before they are joined (page still loading, scrolling…) */
const STABLE_FRAMES = 5;
/** Ends that never settle are not joined (a first visit can move for a while: fonts, icons) */
const PENDING_TIMEOUT = 10000;
/** Points along the neck */
const SAMPLES = 48;

/**
 * Fluid links between two elements side by side, e.g. the card of a side panel and the content
 * it opens: they join like two drops (metaball look). The end of each one stretches out towards
 * the other, the two meet and merge into a neck as high as where both are, which rounds into
 * their edges where they go on above or under it (hollow quarter circle of one cell at most,
 * along their round corners too). Breaking, the neck pinches in the middle and each part goes
 * back into its end. Its panel closing, an end takes the link with it: the link lets go of the
 * other end and goes into it as the panel slides out.
 *
 * The links are drawn by FluidLinks, over the page (they never cover the elements they join).
 */
@Injectable({ providedIn: 'root' })
export class FluidLinkService {
  private svg: SVGSVGElement | null = null;
  private links: Link[] = [];
  private frame = 0;
  private serial = 0;
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  /** The layer the links are drawn in (FluidLinks) */
  attach(svg: SVGSVGElement): void {
    this.svg = svg;
    this.run();
  }

  /**
   * Joins `left` (by its right side) and `right` (by its left side) once they stay in place, if
   * they face each other: visible, at the same height for at least one cell, with nothing between
   * them. Replaces the link of the same key (one breaks while the other grows). Unless it
   * `follow`s them, the link breaks as soon as one of them moves.
   */
  connect(key: string, left: LinkEnd, right: LinkEnd, { follow = false }: LinkOptions = {}): void {
    this.disconnect(key);
    this.links.push({
      key,
      ends: [left, right],
      follow,
      phase: 'pending',
      start: performance.now(),
      from: 0,
      progress: 0,
      stableFrames: 0,
      last: null,
      clips: [clipsOf(left.element), clipsOf(right.element)],
    });
    this.run();
  }

  /**
   * The link breaks: it pinches, then goes back into its ends; or, `toward` one end (its panel
   * sliding out), it lets go of the other one and goes into that end; or it disappears at once
   * (`now`: its panel closed without sliding out), unless it is already going into its end
   */
  disconnect(key: string, { now = false, toward }: { now?: boolean; toward?: Side } = {}): void {
    const time = performance.now();
    for (const link of this.links.filter((l) => l.key === key && !l.toward && (now || l.phase !== 'out'))) {
      if (now || link.phase === 'pending') this.remove(link);
      else this.break(link, time, toward);
    }
  }

  private run(): void {
    if (!this.frame && this.links.length) this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  private tick(now: number): void {
    this.frame = 0;
    for (const link of [...this.links]) this.step(link, now);
    this.run();
  }

  private step(link: Link, now: number): void {
    // An end gone from the page (its panel closed): the link goes with it, nothing is left behind
    if (!link.ends.every((end) => end.element.isConnected)) return this.remove(link);
    const position = link.ends.flatMap(positionOf);
    const moved = !link.last || position.some((value, i) => Math.abs(value - link.last![i]) > 0.5);
    link.last = position;

    if (link.phase === 'pending') {
      link.stableFrames = moved ? 0 : link.stableFrames + 1;
      if (now - link.start > PENDING_TIMEOUT) return this.remove(link);
      if (link.stableFrames < STABLE_FRAMES) return;
      if (!this.canJoin(link)) return this.remove(link);
      link.phase = 'in';
      link.start = now;
    } else if (link.phase !== 'out' && moved && !link.follow) {
      this.break(link, now);
    }

    const fast = this.reducedMotion.matches;
    if (link.phase === 'in') {
      const t = fast ? 1 : Math.min(1, (now - link.start) / DURATION_IN);
      link.progress = easeInOut(t);
      if (t >= 1) link.phase = 'shown';
    } else if (link.phase === 'out') {
      const t = fast ? 1 : Math.min(1, (now - link.start) / (link.toward ? DURATION_AWAY : DURATION_OUT));
      // Going into an end: faster and faster, pulled by its panel
      link.progress = link.from * (1 - (link.toward ? t * t : easeInOut(t)));
      if (t >= 1) return this.remove(link);
    }
    this.render(link);
  }

  /** Both ends visible, facing each other at the same height (one cell at least), nothing between */
  private canJoin(link: Link): boolean {
    const shape = this.shape(link);
    if (shape.bottom - shape.top < cellSize() || shape.r.left < shape.l.right - 0.5) return false;
    // The elements are whole (not cut by their panel)
    const ranges = [shape.leftRange, shape.rightRange];
    const whole = link.ends.every((end, i) => {
      if (end.box) return true;
      const rect = end.element.getBoundingClientRect();
      return rect.top >= ranges[i][0] - 1 && rect.bottom <= ranges[i][1] + 1;
    });
    return whole && !this.obstructed(link, shape);
  }

  /**
   * Something else between the ends, e.g. a field next to the one to join: in the area of each
   * end (its panel), only that end or what holds it may be found there
   */
  private obstructed(link: Link, shape: Shape): boolean {
    const [left, right] = link.ends.map((end) => end.element);
    const [leftArea, rightArea] = link.clips.map((clips) => clips[0]);
    const height = shape.bottom - shape.top;
    for (let x = shape.l.right + 2; x < shape.r.left - 1; x += 6) {
      for (const y of [shape.top + height / 4, shape.top + height / 2, shape.bottom - height / 4]) {
        const hit = document.elementFromPoint(x, y);
        if (!hit) continue;
        if (leftArea?.contains(hit) && !hit.contains(left)) return true;
        if (rightArea?.contains(hit) && !hit.contains(right)) return true;
      }
    }
    return false;
  }

  private break(link: Link, now: number, toward?: Side): void {
    link.phase = 'out';
    link.start = now;
    link.from = link.progress;
    link.toward = toward;
  }

  private remove(link: Link): void {
    this.links = this.links.filter((l) => l !== link);
    link.path?.remove();
    link.mask?.remove();
  }

  /** Both ends (live: the link follows them) and their visible parts */
  private shape(link: Link): Shape {
    const [l, r] = link.ends.map(boxOf);
    const [leftRange, rightRange] = link.clips.map(visibleRange);
    const top = Math.max(l.top, r.top, leftRange[0], rightRange[0]);
    const bottom = Math.min(l.bottom, r.bottom, leftRange[1], rightRange[1]);
    return { l, r, leftRange, rightRange, top, bottom };
  }

  private render(link: Link): void {
    if (!this.svg) return;
    if (!link.path) this.create(link);
    const shape = this.shape(link);
    // Going into one end: the other one lets go first
    const p = link.progress;
    const [left, right] = link.toward === 'left' ? [p, p ** 3] : link.toward === 'right' ? [p ** 3, p] : [p, p];
    link.path!.setAttribute('d', drop(shape, left, right, cellSize()));
    const cut = link.ends
      .map((end, i) => (end.box ? '' : roundedRect(i === 0 ? shape.l : shape.r, 0.5)))
      .join(' ');
    link.cut!.setAttribute('d', cut);
  }

  private create(link: Link): void {
    const id = `fluid-link-${++this.serial}`;
    const mask = document.createElementNS(SVG, 'mask');
    mask.id = id;
    mask.setAttribute('maskUnits', 'userSpaceOnUse');
    for (const [name, value] of [['x', '0'], ['y', '0'], ['width', '100%'], ['height', '100%']]) {
      mask.setAttribute(name, value);
    }
    const all = document.createElementNS(SVG, 'rect');
    for (const [name, value] of [['width', '100%'], ['height', '100%'], ['fill', 'white']]) {
      all.setAttribute(name, value);
    }
    const cut = document.createElementNS(SVG, 'path');
    cut.setAttribute('fill', 'black');
    mask.append(all, cut);
    const path = document.createElementNS(SVG, 'path');
    path.style.fill = 'var(--color-neutral)';
    path.setAttribute('mask', `url(#${id})`);
    this.svg!.append(mask, path);
    Object.assign(link, { mask, cut, path });
  }
}

/**
 * The link with the lobe of each end at `pL` / `pR` of its growth (0: none, 1: joined). Each end
 * grows a lobe (half an ellipse as high as the link) from inside its round end, or from its edge:
 * at first hidden in the end, it stretches towards the other one; where both lobes are, they merge
 * smoothly (metaballs). At 1 the lobes reach so far that the neck is straight. Hollow corners
 * round the neck into the edges of the ends that go on above or under it.
 */
function drop(shape: Shape, pL: number, pR: number, cell: number): string {
  const { l, r } = shape;
  const half = (shape.bottom - shape.top) / 2;
  if (half <= 0.5 || Math.max(pL, pR) <= 0.001) return '';
  const middle = (shape.top + shape.bottom) / 2;
  // Each lobe starts inside its end, where its edge is over the whole height of the link (the
  // centre of a round end; the edge itself if it is straight there)
  const insetL = Math.max(edgeInset(l, 'right', shape.top), edgeInset(l, 'right', shape.bottom));
  const insetR = Math.max(edgeInset(r, 'left', shape.top), edgeInset(r, 'left', shape.bottom));
  const startL = l.right - insetL;
  const startR = r.left + insetR;
  if (startR <= startL) return '';
  // How far each lobe goes out of its end: the two meet at about 40% of the growth
  const gap = Math.max(r.left - l.right, cell);
  const reach = (p: number) => (p >= 1 ? Infinity : (0.75 * gap * p) / (1 - p));
  const outL = reach(pL);
  const outR = reach(pR);
  const lobe = (distance: number, reach: number) =>
    distance <= 0 ? 1 : distance >= reach ? 0 : Math.sqrt(1 - (distance / reach) ** 2);
  const height = (x: number) =>
    half * Math.min(1, Math.hypot(lobe(x - startL, insetL + outL), lobe(startR - x, insetR + outR)));

  const top: Point[] = [];
  const bottom: Point[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const x = startL + ((startR - startL) * i) / SAMPLES;
    const h = height(x);
    top.push([x, middle - h]);
    bottom.push([x, middle + h]);
  }
  const shapes: Point[][] = [[...top, ...bottom.reverse()]];

  // Hollow corners where an end goes on above or under the link, within its visible part
  for (const side of [-1, 1] as const) {
    for (const end of ['left', 'right'] as const) {
      const box = end === 'left' ? l : r;
      const goesOn = side < 0 ? box.top < shape.top - 0.5 : box.bottom > shape.bottom + 0.5;
      if (!goesOn) continue;
      const edge = end === 'left' ? l.right : r.left;
      const line = middle + side * height(Math.min(startR, Math.max(startL, edge)));
      const range = end === 'left' ? shape.leftRange : shape.rightRange;
      const room = side < 0 ? line - range[0] : range[1] - line;
      const radius = Math.min(cell, 0.35 * (end === 'left' ? outL : outR), room);
      if (radius < 0.5) continue;
      const corner = cornerOf(box, end, side);
      const points = hollowCorner(edge, line, radius, corner, end === 'left' ? 1 : -1, side, half);
      if (points) shapes.push(points);
    }
  }
  return shapes.map(polygon).join(' ');
}

/**
 * A hollow corner of `radius` joining the neck (its edge on the line y = `line`) to the edge of
 * an end at x = `edge`, straight or along its round corner. Worked out in a frame where u goes
 * from the edge into the gap (`dirX`) and v from the line away from the neck (`dirY`); it goes on
 * into the end (cut out with it) and into the neck, so no light seam shows.
 */
function hollowCorner(
  edge: number,
  line: number,
  radius: number,
  corner: { radius: number; centre: number },
  dirX: 1 | -1,
  dirY: 1 | -1,
  depth: number,
): Point[] | null {
  const at = (u: number, v: number): Point => [edge + dirX * u, line + dirY * v];
  // Centre of the round corner of the end, from the line (beyond it: positive)
  const cornerV = (corner.centre - line) * dirY;
  let centreU: number;
  let touch: Point;
  if (radius <= cornerV) {
    // Along the straight edge
    centreU = radius;
    touch = [0, radius];
  } else {
    // Along the round corner (outside it)
    const d = corner.radius + radius;
    const dv = radius - cornerV;
    if (dv >= d) return null;
    centreU = -corner.radius + Math.sqrt(d * d - dv * dv);
    if (centreU < 0) return null;
    const k = radius / d;
    touch = [centreU + (-corner.radius - centreU) * k, radius + (cornerV - radius) * k];
  }
  // From the line to the edge, the short way round the hollow
  const start = -Math.PI / 2;
  let sweep = Math.atan2(touch[1] - radius, touch[0] - centreU) - start;
  if (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < -Math.PI) sweep += 2 * Math.PI;
  const points: Point[] = [];
  for (let i = 0; i <= 12; i++) {
    const angle = start + (sweep * i) / 12;
    points.push(at(centreU + radius * Math.cos(angle), radius + radius * Math.sin(angle)));
  }
  const inside = -corner.radius - 1;
  points.push(at(inside, touch[1]), at(inside, -depth), at(centreU, -depth));
  return points;
}

/** How far the edge of a box facing `side` is inside its box at the height y (round corners) */
function edgeInset(box: LinkBox, facing: 'left' | 'right', y: number): number {
  const [top, bottom] = facing === 'right' ? [box.radii[1], box.radii[2]] : [box.radii[0], box.radii[3]];
  const round = (radius: number, dy: number) => radius - Math.sqrt(Math.max(0, radius * radius - dy * dy));
  if (y < box.top + top) return round(top, box.top + top - y);
  if (y > box.bottom - bottom) return round(bottom, y - (box.bottom - bottom));
  return 0;
}

/** The round corner of an end on the side of the link, above (-1) or under (1) it */
function cornerOf(box: LinkBox, end: 'left' | 'right', side: -1 | 1): { radius: number; centre: number } {
  const radius = end === 'left' ? box.radii[side < 0 ? 1 : 2] : box.radii[side < 0 ? 0 : 3];
  return { radius, centre: side < 0 ? box.top + radius : box.bottom - radius };
}

/** A closed outline, always drawn the same way round, so all of them make one filled shape */
function polygon(points: Point[]): string {
  let area = 0;
  points.forEach(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    area += x * ny - nx * y;
  });
  const ordered = area < 0 ? [...points].reverse() : points;
  return 'M' + ordered.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' L') + ' Z';
}

/** Outline of a box (with its corners), `inset` px inside it */
function roundedRect(box: LinkBox, inset: number): string {
  const l = box.left + inset;
  const t = box.top + inset;
  const r = box.right - inset;
  const b = box.bottom - inset;
  const max = Math.max(0, Math.min(r - l, b - t) / 2);
  const [tl, tr, br, bl] = box.radii.map((radius) => Math.max(0, Math.min(radius - inset, max)));
  return (
    `M${l + tl},${t} H${r - tr} A${tr},${tr} 0 0 1 ${r},${t + tr} V${b - br} ` +
    `A${br},${br} 0 0 1 ${r - br},${b} H${l + bl} A${bl},${bl} 0 0 1 ${l},${b - bl} V${t + tl} ` +
    `A${tl},${tl} 0 0 1 ${l + tl},${t} Z`
  );
}

function boxOf(end: LinkEnd): LinkBox {
  if (end.box) return end.box();
  const rect = end.element.getBoundingClientRect();
  const style = getComputedStyle(end.element);
  const radius = (property: string) => radiusPx(style.getPropertyValue(property), rect);
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    radii: [
      radius('border-top-left-radius'),
      radius('border-top-right-radius'),
      radius('border-bottom-right-radius'),
      radius('border-bottom-left-radius'),
    ],
  };
}

/** Watched: where the element is, and its size (only its position for a shape given by `box`) */
function positionOf(end: LinkEnd): number[] {
  const rect = end.element.getBoundingClientRect();
  return end.box ? [rect.left, rect.top, rect.width] : [rect.left, rect.top, rect.width, rect.height];
}

/** "32px", "32px 16px" (the first one), "50%" (of the smaller side) */
function radiusPx(value: string, rect: DOMRect): number {
  const first = value.trim().split(/\s+/)[0] ?? '0';
  const amount = parseFloat(first) || 0;
  const px = first.endsWith('%') ? (amount / 100) * Math.min(rect.width, rect.height) : amount;
  return Math.min(px, rect.width / 2, rect.height / 2);
}

/** The areas that cut an element: its scrolling ancestors, nearest first */
function clipsOf(element: HTMLElement): HTMLElement[] {
  const clips: HTMLElement[] = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY !== 'visible') clips.push(parent);
  }
  return clips;
}

function visibleRange(clips: HTMLElement[]): [number, number] {
  let top = 0;
  let bottom = window.innerHeight;
  for (const clip of clips) {
    const rect = clip.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return [top, bottom];
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function cellSize(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cell-size')) || 32;
}
