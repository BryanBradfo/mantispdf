/** `[a, b, c, d, e, f]` as in PDF and canvas: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `inner` first, then `outer`. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

export const chain = (...m: Matrix[]): Matrix => m.reduce(multiply);
export const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
export const scale = (x: number, y: number): Matrix => [x, 0, 0, y, 0, 0];

/** Clockwise on a page whose y axis goes down. */
export function rotate(degrees: number): Matrix {
  const r = (degrees * Math.PI) / 180;
  const [s, c] = [Math.sin(r), Math.cos(r)];
  return [c, s, -s, c, 0, 0];
}

export const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** How much lengths grow, on average. */
export const growth = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** The upright box around a transformed rectangle: `[left, top, right, bottom]`. */
export function bounds(m: Matrix, x: number, y: number, w: number, h: number): [number, number, number, number] {
  const p = [apply(m, x, y), apply(m, x + w, y), apply(m, x, y + h), apply(m, x + w, y + h)];
  const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
