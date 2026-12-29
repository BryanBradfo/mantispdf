import type { Box, Canvas } from "../pptx/canvas";
import { hex, type Colour } from "../pptx/colour";
import { chain, rotate, scale, translate, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";

const [RED, AMBER, GREEN, GREY, BLACK, BLUE, PALE, WHITE] = ["D65532", "E9B44C", "5BA37B", "7F7F7F", "404040", "4F81BD", "D0D0D0", "FFFFFF"].map((c) => hex(c)!);
const UNIT: Box = { x: 0, y: 0, w: 1, h: 1 };

/** The signs of conditional formats: `index` counts from the lowest of `of`. */
export function drawIcon(canvas: Canvas, set: string, index: number, of: number, box: Box, at: Matrix): void {
  if (/^NoIcons$/i.test(set)) return;
  const m = chain(at, translate(box.x, box.y), scale(box.w, box.h));
  const put = (p: Path, colour: Colour, on = m) => canvas.fill(p.segments, on, { kind: "solid", colour }, UNIT);
  const disc = (colour: Colour, r = 0.44) => put(new Path().ellipse(0.5, 0.5, r, r), colour);
  const step = of > 1 ? index / (of - 1) : 0;
  const tone = step === 0 ? RED : step === 1 ? GREEN : AMBER;
  const check = new Path().polygon(0.2, 0.52, 0.32, 0.4, 0.44, 0.53, 0.7, 0.24, 0.82, 0.36, 0.44, 0.76);
  const cross = new Path().polygon(0.26, 0.36, 0.36, 0.26, 0.5, 0.4, 0.64, 0.26, 0.74, 0.36, 0.6, 0.5, 0.74, 0.64, 0.64, 0.74, 0.5, 0.6, 0.36, 0.74, 0.26, 0.64, 0.4, 0.5);
  const mark = new Path().rect(0.43, 0.2, 0.14, 0.38).rect(0.43, 0.66, 0.14, 0.14);

  if (/Arrows/i.test(set)) {
    // Straight up and down at the ends, level in the middle, slanted between.
    const turn = of === 4 ? [180, 135, 45, 0][index] : 180 * (1 - step);
    const p = new Path().polygon(0.5, 0.06, 0.92, 0.5, 0.65, 0.5, 0.65, 0.94, 0.35, 0.94, 0.35, 0.5, 0.08, 0.5);
    put(p, /Gray/i.test(set) ? GREY : tone, chain(m, translate(0.5, 0.5), rotate(turn ?? 0), translate(-0.5, -0.5)));
  } else if (/Triangles/i.test(set)) {
    put(step === 1 ? new Path().polygon(0.5, 0.2, 0.92, 0.8, 0.08, 0.8) : step === 0 ? new Path().polygon(0.08, 0.2, 0.92, 0.2, 0.5, 0.8) : new Path().rect(0.08, 0.38, 0.84, 0.24), tone);
  } else if (/Flags/i.test(set)) {
    put(new Path().rect(0.16, 0.06, 0.09, 0.9), GREY);
    put(new Path().polygon(0.25, 0.08, 0.92, 0.32, 0.25, 0.58), tone);
  } else if (/Signs/i.test(set)) {
    if (step === 1) disc(GREEN);
    else if (step === 0) put(new Path().polygon(0.5, 0.02, 0.98, 0.5, 0.5, 0.98, 0.02, 0.5), RED);
    else put(new Path().polygon(0.5, 0.08, 0.96, 0.92, 0.04, 0.92), AMBER);
  } else if (/Symbols/i.test(set)) {
    const bare = /Symbols2/i.test(set);
    if (!bare) disc(tone);
    put(step === 1 ? check : step === 0 ? cross : mark, bare ? tone : WHITE);
  } else if (/Stars/i.test(set)) {
    const star = (half: boolean) => {
      const p = new Path();
      const points: number[] = [];
      for (let i = 0; i <= (half ? 5 : 9); i++) {
        const [t, r] = [(i * Math.PI) / 5, i % 2 === 0 ? 0.48 : 0.2];
        points.push(0.5 - r * Math.sin(t), 0.52 - r * Math.cos(t));
      }
      return p.polygon(...points);
    };
    put(star(false), step === 1 ? AMBER : PALE);
    if (step > 0 && step < 1) put(star(true), AMBER);
  } else if (/Quarters/i.test(set)) {
    disc(PALE);
    // More of it is dark the lower the value.
    const part = 1 - step;
    if (part === 1) disc(BLACK);
    else if (part > 0) {
      const p = new Path().move(0.5, 0.5);
      for (let i = 0; i <= 24; i++) p.line(0.5 + 0.44 * Math.sin((i / 24) * part * 2 * Math.PI), 0.5 - 0.44 * Math.cos((i / 24) * part * 2 * Math.PI));
      put(p.close(), BLACK);
    }
  } else if (/Rating/i.test(set)) {
    // Bars of a signal: one more than the step for four of them, none at first for five.
    const lit = of === 5 ? index : index + 1;
    for (let i = 0; i < 4; i++) put(new Path().rect(0.06 + i * 0.23, 0.7 - i * 0.2, 0.18, 0.24 + i * 0.2), i < lit ? BLUE : PALE);
  } else if (/Boxes/i.test(set)) {
    for (let i = 0; i < 4; i++) put(new Path().rect(i % 2 ? 0.52 : 0.08, i < 2 ? 0.52 : 0.08, 0.4, 0.4), i < index ? BLUE : PALE);
  } else if (/RedToBlack/i.test(set)) disc([BLACK, GREY, hex("E6A9A0")!, RED][index] ?? RED);
  else if (of === 4) disc([BLACK, RED, AMBER, GREEN][index] ?? GREEN);
  else {
    if (/TrafficLights2/i.test(set)) put(new Path().rect(0.02, 0.02, 0.96, 0.96), BLACK);
    disc(tone, /TrafficLights2/i.test(set) ? 0.38 : 0.44);
  }
}
