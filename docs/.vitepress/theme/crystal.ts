type Point = readonly [x: number, y: number];
type Triangle = readonly [Point, Point, Point];
type Rgb = readonly [red: number, green: number, blue: number];

interface Face {
  path: Path2D;
  middle: Point;
  normal: readonly [x: number, y: number, z: number];
  coral: boolean;
}

interface CrystalOptions {
  /** Picks the pattern of cuts. */
  seed: number;
  /** Index of the one coral face. */
  coral: number;
}

/** Darkest to brightest. */
const RAMP: readonly Rgb[] = [
  [19, 17, 47],
  [27, 24, 64],
  [46, 42, 107],
  [74, 68, 153],
  [135, 131, 201],
  [217, 215, 240],
];
const CORAL = "#e8623d";
const SEAM = "#0f0d28";
const SPOKES = 11;
const RINGS = [0.07, 0.17, 0.34, 0.58, 0.92, 1.8];
const MAX_PIXEL_RATIO = 2;

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rings of points around the centre, joined into triangles. */
function cut(center: Point, size: number, random: () => number): Triangle[] {
  const rings = RINGS.map((radius, ring) =>
    Array.from({ length: SPOKES }, (_, spoke): Point => {
      const angle =
        ((spoke + (ring % 2) * 0.5 + (random() - 0.5) * 0.55) / SPOKES) * Math.PI * 2 - 0.3;
      const wobble = ring < RINGS.length - 1 ? 0.4 : 0.1;
      const reach = radius * size * (1 + (random() - 0.5) * wobble);
      return [center[0] + Math.cos(angle) * reach * 1.12, center[1] + Math.sin(angle) * reach];
    }),
  );
  const at = (ring: number, spoke: number): Point => rings[ring]?.[spoke % SPOKES] ?? center;

  const triangles: Triangle[] = [];
  for (let spoke = 0; spoke < SPOKES; spoke++)
    triangles.push([center, at(0, spoke), at(0, spoke + 1)]);
  for (let ring = 0; ring < RINGS.length - 1; ring++)
    for (let spoke = 0; spoke < SPOKES; spoke++) {
      const inner = at(ring, spoke);
      const innerNext = at(ring, spoke + 1);
      const outer = at(ring + 1, spoke);
      const outerNext = at(ring + 1, spoke + 1);
      if (ring % 2 === 0) triangles.push([inner, outer, innerNext], [innerNext, outer, outerNext]);
      else triangles.push([inner, outer, outerNext], [inner, outerNext, innerNext]);
    }
  return triangles;
}

function shade(light: number): string {
  const position = Math.min(0.999, Math.max(0, light)) * (RAMP.length - 1);
  const step = Math.floor(position);
  const from = RAMP[step] ?? [0, 0, 0];
  const to = RAMP[step + 1] ?? from;
  const mix = (channel: 0 | 1 | 2) =>
    Math.floor(from[channel] + (to[channel] - from[channel]) * (position - step));
  return `rgb(${mix(0)} ${mix(1)} ${mix(2)})`;
}

/**
 * Puts the cut crystal of synthryn.com behind the top of every page. A light drifts across it while
 * it is on screen; with reduced motion it stays still.
 */
export function showCrystal({ seed, coral }: CrystalOptions): void {
  const stage = document.createElement("div");
  stage.className = "crystal";
  stage.ariaHidden = "true";
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (context === null) return;
  stage.append(canvas);
  document.body.prepend(stage);

  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let width = 0;
  let height = 0;
  let faces: Face[] = [];
  let seconds = 0;
  let previous = 0;
  let frame = 0;

  function build(): void {
    const random = seededRandom(seed);
    const small = width < 900;
    const size = Math.max(height, width * 0.62) * (small ? 0.72 : 1);
    const center: Point = [width * (small ? 0.72 : 0.665), height * (small ? 0.27 : 0.36)];
    faces = cut(center, size, random).map(([a, b, c], index) => {
      const middle: Point = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
      const angle =
        Math.atan2(middle[1] - center[1], middle[0] - center[0]) + (random() - 0.5) * 1.5;
      const tilt = 0.32 + random() * 0.5;
      const path = new Path2D();
      path.moveTo(...a);
      path.lineTo(...b);
      path.lineTo(...c);
      path.closePath();
      return {
        path,
        middle,
        normal: [
          Math.cos(angle) * Math.sin(tilt),
          Math.sin(angle) * Math.sin(tilt),
          Math.cos(tilt),
        ],
        coral: index === coral,
      };
    });
  }

  function paint(target: CanvasRenderingContext2D): void {
    const x = width * (0.5 + 0.42 * Math.cos(seconds * 0.17 + 1.75));
    const y = height * (0.4 + 0.4 * Math.sin(seconds * 0.23 + 3.9));
    const distance = Math.max(height * 0.62, width * 0.6);
    target.lineJoin = "round";
    target.lineWidth = 1.2;
    target.strokeStyle = SEAM;
    for (const { path, middle, normal, coral: accent } of faces) {
      const dx = x - middle[0];
      const dy = y - middle[1];
      const facing = Math.max(
        0,
        (normal[0] * dx + normal[1] * dy + normal[2] * distance) / Math.hypot(dx, dy, distance),
      );
      target.fillStyle = accent ? CORAL : shade(0.04 + 0.6 * facing ** 3 + 0.42 * facing ** 18);
      target.fill(path);
      target.stroke(path);
    }
  }

  function animate(now: number): void {
    if (context === null) return;
    seconds += Math.min((now - (previous || now)) / 1000, 0.05);
    previous = now;
    paint(context);
    frame = requestAnimationFrame(animate);
  }

  new ResizeObserver(() => {
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    ({ width, height } = stage.getBoundingClientRect());
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    build();
    paint(context);
  }).observe(stage);

  if (still) return;
  new IntersectionObserver((entries) => {
    cancelAnimationFrame(frame);
    if (entries.at(-1)?.isIntersecting !== true) return;
    previous = 0;
    frame = requestAnimationFrame(animate);
  }).observe(stage);
}
