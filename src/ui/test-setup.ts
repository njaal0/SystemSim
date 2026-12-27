import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only unmounts automatically when Vitest globals are on.
// They are off here, so unmount rendered components after every UI test.
afterEach(() => {
  cleanup();
});
