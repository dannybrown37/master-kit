import { describe, expect, it } from "vitest";
import { MODULE_HELP, PARAM_HELP } from "./explain.ts";
import { MODULES, PARAMS } from "./settings.ts";

describe("help text", () => {
  it.each(MODULES.map((m) => [m]))("module %s has help", (m) => {
    expect(MODULE_HELP[m].length).toBeGreaterThan(40);
  });

  it.each(PARAMS.map((p) => [p.key]))("knob %s has help", (key) => {
    expect(PARAM_HELP[key].length).toBeGreaterThan(20);
  });

  it("has no help for knobs that don't exist", () => {
    expect(Object.keys(PARAM_HELP).sort()).toEqual(PARAMS.map((p) => p.key).sort());
  });
});
