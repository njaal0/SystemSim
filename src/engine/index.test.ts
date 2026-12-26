import { describe, expect, it } from "vitest";

import { ENGINE_VERSION } from "./index.ts";

describe("engine entry point", () => {
  it("exports a version number", () => {
    expect(ENGINE_VERSION).toBe(1);
  });
});
