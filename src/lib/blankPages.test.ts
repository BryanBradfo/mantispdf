import { describe, expect, it } from "vitest";
import { doubted, measurePage, noteChoices, pagesWith, withChoices, type PageVerdicts } from "./blankPages";

const W = 595;
const H = 842;
type Tone = [number, number, number];

/** A page at 1 px per point; `paper` gives the tone at a place, marks are drawn over it. */
function sheet(paper: Tone | ((x: number, y: number) => number) = [255, 255, 255]) {
  const data = new Uint8ClampedArray(W * H * 4);
  const set = (x: number, y: number, tone: Tone) => {
    const i = (y * W + x) * 4;
    [data[i], data[i + 1], data[i + 2], data[i + 3]] = [...tone, 255];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (typeof paper === "function") {
        const v = paper(x, y);
        set(x, y, [v, v, v]);
      } else set(x, y, paper);
    }
  }
  const page = {
    rect(x: number, y: number, w: number, h: number, tone: Tone = [0, 0, 0]) {
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) set(i, j, tone);
      return page;
    },
    disc(cx: number, cy: number, r: number, tone: Tone = [20, 20, 20]) {
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r) set(cx + i, cy + j, tone);
      return page;
    },
    measure: () => measurePage(data, W, H, 1),
  };
  return page;
}

/** Repeatable scanner noise of about ±`size`. */
function noisy(base: (x: number, y: number) => number, size = 4) {
  let seed = 7;
  return (x: number, y: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.round(base(x, y) + ((seed >> 12) % (2 * size + 1)) - size);
  };
}
const scanned = () => sheet(noisy(() => 236));
const all = (v: PageVerdicts["strict"]): PageVerdicts => ({ strict: v, normal: v, scan: v });

describe("measurePage", () => {
  it("calls an untouched page blank at every level, white or tinted", () => {
    expect(sheet().measure()).toEqual(all("blank"));
    expect(sheet([250, 240, 205]).measure()).toEqual(all("blank"));
  });

  it("never calls a dark or a vividly coloured page blank", () => {
    expect(sheet([10, 10, 10]).measure()).toEqual(all("content"));
    for (const tone of [[20, 40, 110], [220, 30, 30], [0, 90, 200], [20, 150, 60]] as Tone[]) expect(sheet(tone).measure()).toEqual(all("content"));
  });

  it("keeps a page of text, a photo-sized block and a pale box", () => {
    const text = sheet();
    for (let line = 0; line < 30; line++) for (let c = 0; c < 60; c++) text.rect(70 + c * 7, 80 + line * 16, 4, 7);
    expect(text.measure()).toEqual(all("content"));
    expect(sheet().rect(100, 200, 300, 300, [120, 140, 90]).measure()).toEqual(all("content"));
    expect(sheet().rect(100, 200, 300, 300, [235, 235, 235]).measure().normal).toBe("content");
  });

  it("asks to check a page that holds only a page number", () => {
    expect(sheet().rect(290, 800, 4, 7).rect(296, 800, 4, 7).measure()).toEqual({ strict: "content", normal: "check", scan: "check" });
    expect(scanned().rect(290, 800, 4, 7, [40, 40, 40]).rect(296, 800, 4, 7, [40, 40, 40]).measure().scan).toBe("check");
  });

  it("asks to check a page that holds only a thin signature", () => {
    const page = scanned();
    for (let i = 0; i < 120; i++) page.rect(380 + i, 700 + Math.round(8 * Math.sin(i / 6)), 1, 2, [60, 60, 140]);
    expect(page.measure()).toMatchObject({ normal: "check", scan: "check" });
  });

  it("sees through scanner noise, uneven light, dust and an edge shadow", () => {
    expect(scanned().measure()).toEqual({ strict: "content", normal: "blank", scan: "blank" });
    expect(sheet(noisy((x) => 240 - (x / W) * 50)).measure().normal).toBe("blank");
    const dusty = scanned().rect(0, 0, 9, H, [70, 70, 70]);
    for (let i = 0; i < 20; i++) dusty.rect(40 + i * 25, 60 + i * 35, 2, 2, [50, 50, 50]);
    expect(dusty.measure().normal).toBe("blank");
  });

  it("ignores show-through and punch holes only at the scan level", () => {
    const back = scanned();
    for (let line = 0; line < 30; line++) for (let c = 0; c < 60; c++) back.rect(70 + c * 7, 80 + line * 16, 4, 7, [186, 186, 186]);
    expect(back.measure()).toMatchObject({ normal: "content", scan: "blank" });
    const holes = scanned().disc(30, 300, 8).disc(30, 540, 8);
    expect(holes.measure()).toMatchObject({ scan: "blank" });
    expect(holes.measure().normal).not.toBe("blank");
    // A round sticker with a number in it is not a hole.
    expect(scanned().disc(30, 300, 9).rect(28, 296, 3, 9, [235, 235, 235]).measure().scan).toBe("check");
    // The same disc in the middle of the page was drawn there.
    expect(scanned().disc(300, 400, 8).measure().scan).toBe("check");
  });

  it("keeps a scanned line of text cut by the edge", () => {
    for (const y of [0, H - 9]) {
      const page = scanned();
      for (let c = 0; c < 70; c++) page.rect(50 + c * 7, y, 4, 9, [40, 40, 40]);
      const { normal, scan } = page.measure();
      expect([normal, scan]).not.toContain("blank");
    }
  });

  it("keeps a pale drawing on a clean page", () => {
    expect(sheet().rect(100, 200, 300, 300, [244, 244, 244]).measure().normal).toBe("content");
  });

  it("does not take a pattern of tiny dots for dust", () => {
    const dots = sheet();
    for (let y = 100; y < 700; y += 8) for (let x = 60; x < 520; x += 8) dots.rect(x, y, 1, 1, [90, 90, 90]);
    expect(dots.measure().normal).toBe("content");
  });
});

describe("selection", () => {
  const verdicts = new Map<number, PageVerdicts>([
    [3, { strict: "content", normal: "blank", scan: "blank" }],
    [1, all("blank")],
    [2, { strict: "content", normal: "check", scan: "blank" }],
  ]);

  it("lists the pages of a level in order", () => {
    expect(pagesWith(verdicts, "strict", "blank")).toEqual([1]);
    expect(pagesWith(verdicts, "normal", "blank")).toEqual([1, 3]);
    expect(pagesWith(verdicts, "normal", "check")).toEqual([2]);
  });

  it("keeps the user's own choices through several levels", () => {
    const [normal, strict, scan] = [[1, 3], [1], [1, 3, 5]];
    // Page 3 is put back by hand, page 5 is added by hand.
    let choices = noteChoices(new Map(), normal, [1, 5], 6);
    expect(withChoices(strict, choices)).toEqual([1, 5]);
    choices = noteChoices(choices, strict, [1, 5], 6);
    expect(withChoices(scan, choices)).toEqual([1, 5]);
    choices = noteChoices(choices, scan, [1, 5], 6);
    expect(withChoices(normal, choices)).toEqual([1, 5]);
    // Page 5 is put back in turn.
    choices = noteChoices(choices, normal, [1], 6);
    expect(withChoices(scan, choices)).toEqual([1]);
  });

  it("lowers only blank pages to be checked", () => {
    expect(doubted({ strict: "content", normal: "blank", scan: "blank" })).toEqual({ strict: "content", normal: "check", scan: "check" });
  });
});
