import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AssumptionsPage } from "./AssumptionsPage.tsx";
import { ASSUMPTION_SECTIONS, SOURCE_LABELS } from "./content.ts";

describe("AssumptionsPage", () => {
  it("focuses its heading when it opens", () => {
    render(<AssumptionsPage />);

    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Assumptions and limits" }));
  });

  it("shows every section and every entry, each with its source", () => {
    render(<AssumptionsPage />);

    for (const section of ASSUMPTION_SECTIONS) {
      const region = screen.getByRole("region", { name: section.heading });
      for (const entry of section.entries) {
        const term = within(region).getByText(entry.heading);
        const description = term.nextElementSibling;
        expect(description?.textContent).toBe(`${entry.text} Source: ${SOURCE_LABELS[entry.source]}.`);
      }
    }
  });

  it("names CLAUDE.md as the project notes", () => {
    render(<AssumptionsPage />);

    expect(screen.getAllByText("Source: Project notes (CLAUDE.md).").length).toBeGreaterThan(0);
    expect(screen.queryByText("Source: CLAUDE.md.")).toBeNull();
  });

  it("links back to the simulator at the top and the bottom", () => {
    render(<AssumptionsPage />);

    const links = screen.getAllByRole("link", { name: "Back to the simulator" });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#", "#"]);
  });
});
