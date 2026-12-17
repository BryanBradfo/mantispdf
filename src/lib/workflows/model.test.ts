import { describe, expect, it } from "vitest";
import { tFor } from "../../i18n/testUtils";
import {
  MAX_STEPS,
  accepts,
  addBlock,
  addStep,
  columns,
  firstStepProblem,
  insertIndex,
  makeStep,
  moveStep,
  orderProblem,
  removeStep,
  restoreSteps,
  updateSettings,
  withoutSecrets,
} from "./model";
import { PRESET_IDS, presetStepIds, presetSteps } from "./presets";
import { STEPS, stepProblem, type StepId, type Tr } from "./steps";
import { addSaved, deleteSaved, loadSaved, SAVED_KEY, serializeSaved } from "./saved";

const tr: Tr = {
  locale: "en",
  wf: tFor("workflows"),
  stamp: tFor("stamp"),
  watermark: tFor("watermark"),
  images: tFor("imagesToPdf"),
  pages: tFor("pages"),
  ocr: tFor("ocr"),
  bates: tFor("bates"),
};

const ids = (steps: { id: StepId }[]) => steps.map((s) => s.id);

describe("order rules", () => {
  it("keeps an input step first and a final step last, one of each, at most 8 steps", () => {
    expect(orderProblem([])).toBe("empty");
    expect(orderProblem(["pdfs", "compress", "encrypt"])).toBeNull();
    expect(orderProblem(["compress", "pdfs"])).toBe("inputNotFirst");
    expect(orderProblem(["pdfs", "images"])).toBe("inputNotFirst");
    expect(orderProblem(["encrypt", "compress"])).toBe("finalNotLast");
    expect(orderProblem(["split", "encrypt"])).toBe("finalNotLast");
    expect(orderProblem(Array(MAX_STEPS + 1).fill("compress"))).toBe("tooMany");
  });

  it("blocks what the add menu must not offer", () => {
    expect(addBlock(["pdfs"], "images")).toBe("firstTaken");
    expect(addBlock(["compress", "encrypt"], "split")).toBe("lastTaken");
    expect(addBlock(Array(MAX_STEPS).fill("compress"), "rotate")).toBe("full");
    expect(addBlock(["compress"], "pdfs")).toBeNull();
    expect(addBlock(["compress"], "encrypt")).toBeNull();
  });

  it("puts an added step at its place", () => {
    expect(insertIndex(["compress", "encrypt"], "rotate")).toBe(1);
    expect(insertIndex(["compress"], "pdfs")).toBe(0);
    expect(insertIndex(["compress"], "split")).toBe(1);
    let steps = [makeStep("compress", tr), makeStep("encrypt", tr)];
    steps = addStep(steps, makeStep("rotate", tr))!;
    steps = addStep(steps, makeStep("unlock", tr))!;
    expect(ids(steps)).toEqual(["unlock", "compress", "rotate", "encrypt"]);
    expect(addStep(steps, makeStep("split", tr))).toBeNull();
  });

  it("refuses moves that break the order, allows the others", () => {
    const steps = [makeStep("pdfs", tr), makeStep("compress", tr), makeStep("rotate", tr), makeStep("encrypt", tr)];
    expect(ids(moveStep(steps, 1, 2)!)).toEqual(["pdfs", "rotate", "compress", "encrypt"]);
    expect(moveStep(steps, 1, 0)).toBeNull();
    expect(moveStep(steps, 2, 3)).toBeNull();
    expect(moveStep(steps, 0, 1)).toBeNull();
    expect(moveStep(steps, 1, 1)).toBeNull();
    expect(moveStep(steps, 1, 9)).toBeNull();
  });

  it("removes and updates by key", () => {
    const a = makeStep("watermark", tr);
    const b = makeStep("compress", tr);
    expect(ids(removeStep([a, b], a.key))).toEqual(["compress"]);
    expect(updateSettings([a, b], a.key, { opacity: 80 })[0].settings).toEqual({ text: "CONFIDENTIAL", opacity: 80 });
  });

  it("names the first step that needs a setting", () => {
    const steps = presetSteps("mergeNumberProtect", tr);
    expect(firstStepProblem(steps, tr)).toEqual({ index: 2, problem: "Type a password." });
    const ready = updateSettings(steps, steps[2].key, { password: "a", confirm: "a" });
    expect(firstStepProblem(ready, tr)).toBeNull();
  });

  it("tells what the run's files must be", () => {
    expect(accepts(presetSteps("cleanShare", tr))).toBe("pdf");
    expect(accepts(presetSteps("mergeNumberProtect", tr))).toBe("pdfs");
    expect(accepts(presetSteps("scansSearchable", tr))).toBe("images");
    expect(accepts([makeStep("unlock", tr), makeStep("compress", tr)])).toBe("pdf");
  });

  it("splits a chain into first, then, finally", () => {
    expect(columns([1, 2, 3, 4])).toEqual({ first: 1, then: [2, 3], last: 4 });
    expect(columns([1, 2])).toEqual({ first: 1, then: [], last: 2 });
    expect(columns([1])).toEqual({ first: 1, then: [], last: null });
  });
});

describe("presets", () => {
  it("are the five of the spec, in a valid order, every name translated in both languages", () => {
    expect(PRESET_IDS.map(presetStepIds)).toEqual([
      ["sanitize", "removeMetadata", "compress"],
      ["pdfs", "pageNumbers", "encrypt"],
      ["images", "ocr", "compress"],
      ["redact", "watermark", "removeMetadata"],
      ["nUp", "pageNumbers"],
    ]);
    for (const id of PRESET_IDS) {
      expect(orderProblem(presetStepIds(id))).toBeNull();
      expect(tFor("workflows", "fr")(`preset.${id}`)).not.toBe(tFor("workflows")(`preset.${id}`));
    }
  });

  it("carry their own settings: CONFIDENTIAL in the UI language, 2 per sheet", () => {
    expect(presetSteps("confidentialCopy", tr)[1].settings.text).toBe("CONFIDENTIAL");
    const fr: Tr = { ...tr, locale: "fr", watermark: tFor("watermark", "fr"), stamp: tFor("stamp", "fr"), wf: tFor("workflows", "fr") };
    expect(presetSteps("confidentialCopy", fr)[1].settings.text).toBe("CONFIDENTIEL");
    expect(presetSteps("print2", tr)[0].settings.perSheet).toBe(2);
  });

  it("only need the settings that are personal (a password, the words to redact)", () => {
    const missing = PRESET_IDS.flatMap((id) => presetSteps(id, tr).flatMap((s) => (stepProblem(s.id, s.settings, tr) ? [`${id}:${s.id}`] : [])));
    expect(missing).toEqual(["mergeNumberProtect:encrypt", "confidentialCopy:redact"]);
  });
});

describe("every step", () => {
  it("has a name, a description and a valid default (or only a personal setting to type)", () => {
    const en = tFor("workflows");
    for (const def of STEPS) {
      expect(en(`step.${def.id}`)).not.toMatch(/^step\./);
      expect(en(`about.${def.id}`)).not.toMatch(/^about\./);
      expect(def.summary(def.defaults(tr), tr)).toEqual(expect.any(String));
    }
  });
});

describe("saved workflows", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
  };

  it("store names, step ids and settings, never a password", () => {
    const store = memory();
    const steps = updateSettings(presetSteps("mergeNumberProtect", tr), "", {});
    steps[2] = { ...steps[2], settings: { password: "hunter2", confirm: "hunter2" } };
    const list = addSaved(store, [], "  Board pack  ", steps, "w1");
    const raw = store.data.get(SAVED_KEY)!;
    expect(raw).not.toContain("hunter2");
    expect(JSON.parse(raw)).toEqual([
      {
        id: "w1",
        name: "Board pack",
        steps: [
          { step: "pdfs", settings: {} },
          { step: "pageNumbers", settings: { anchor: "bottom-center", format: "n" } },
          { step: "encrypt", settings: {} },
        ],
      },
    ]);
    // Not kept in memory either.
    expect(list[0].steps[2].settings).toEqual({ password: "", confirm: "" });
    expect(loadSaved(store, tr).map((w) => [w.name, ids(w.steps)])).toEqual([["Board pack", ["pdfs", "pageNumbers", "encrypt"]]]);
  });

  it("delete one", () => {
    const store = memory();
    let list = addSaved(store, [], "A", [makeStep("compress", tr)], "a");
    list = addSaved(store, list, "B", [makeStep("rotate", tr)], "b");
    list = deleteSaved(store, list, "a");
    expect(loadSaved(store, tr).map((w) => w.id)).toEqual(["b"]);
  });

  it("read bad JSON as an empty list", () => {
    const store = memory();
    store.setItem(SAVED_KEY, "{not json");
    expect(loadSaved(store, tr)).toEqual([]);
    store.setItem(SAVED_KEY, JSON.stringify({ a: 1 }));
    expect(loadSaved(store, tr)).toEqual([]);
    expect(loadSaved(null, tr)).toEqual([]);
  });

  it("drop unknown step ids and bad settings, and workflows left invalid", () => {
    const store = memory();
    store.setItem(
      SAVED_KEY,
      JSON.stringify([
        { id: "x", name: "Old", steps: [{ step: "teleport" }, { step: "watermark", settings: { text: 42, opacity: 55, extra: "y" } }, { step: "compress" }] },
        { id: "y", name: "Broken", steps: [{ step: "encrypt" }, { step: "compress" }] },
        { id: "z", name: "", steps: [{ step: "compress" }] },
        { id: "x", name: "Duplicate id", steps: [{ step: "compress" }] },
        { id: "e", name: "Empty", steps: [{ step: "teleport" }] },
        { id: "p", name: "Secret", steps: [{ step: "encrypt", settings: { password: "leaked", confirm: "leaked" } }] },
        "junk",
      ]),
    );
    const list = loadSaved(store, tr);
    expect(list.map((w) => w.id)).toEqual(["x", "p"]);
    expect(ids(list[0].steps)).toEqual(["watermark", "compress"]);
    expect(list[0].steps[0].settings).toEqual({ text: "CONFIDENTIAL", opacity: 55 });
    expect(list[1].steps[0].settings).toEqual({ password: "", confirm: "" });
    expect(restoreSteps("nope", tr)).toBeNull();
  });

  it("serialize without secrets whatever the settings hold", () => {
    const s = withoutSecrets({ key: "k", id: "unlock", settings: { password: "p" } });
    expect(s.settings).toEqual({ password: "" });
    expect(serializeSaved([{ id: "a", name: "A", steps: [{ key: "k", id: "unlock", settings: { password: "p" } }] }])).not.toContain('"p"');
  });
});
