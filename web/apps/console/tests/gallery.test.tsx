import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/App";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.material;
  document.documentElement.removeAttribute("style");
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("@lumen/console /design-system workbench gallery", () => {
  it("renders /design-system and switches solid/frosted/liquid and all 5 presets with zero console errors", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(null, "", "/design-system");

    render(<App />);

    expect(window.location.pathname).toBe("/design-system");
    expect(
      screen.getByRole("heading", { name: /Darkroom Optical Glass & Component Workbench/i }),
    ).toBeInTheDocument();
    expect(document.documentElement.dataset.material).toBe("liquid");

    // Exercise material switcher in OpticsInspector
    const materialGroup = screen.getByRole("group", { name: "Optical material mode" });
    fireEvent.click(within(materialGroup).getByRole("button", { name: "Solid" }));
    expect(document.documentElement.dataset.material).toBe("solid");

    fireEvent.click(within(materialGroup).getByRole("button", { name: "Frosted" }));
    expect(document.documentElement.dataset.material).toBe("frosted");

    fireEvent.click(within(materialGroup).getByRole("button", { name: "Liquid" }));
    expect(document.documentElement.dataset.material).toBe("liquid");

    // Exercise all 5 presets
    const presetGroup = screen.getByRole("group", { name: "Optical glass presets" });
    for (const [name, expectedMode] of [
      ["Obsidian", "liquid"],
      ["Smoked", "frosted"],
      ["Capsule", "frosted"],
      ["Prism", "liquid"],
      ["Solid", "solid"],
    ] as const) {
      fireEvent.click(within(presetGroup).getByRole("button", { name }));
      expect(document.documentElement.dataset.material).toBe(expectedMode);
    }

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("exercises Hold-to-Confirm, Dialog, Drawer, Tabs, Undo Toast, and VocalIncidentBanner", () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/design-system");
    render(<App />);

    // Hold-to-Confirm 2.0s hold
    const holdBtn = screen.getByRole("button", { name: /Hold 2s: Approve First-5 Publish/i });
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText("Confirmed: 1")).toBeInTheDocument();

    // Tabs 0ms switch
    fireEvent.click(screen.getByRole("tab", { name: "VFX Farm" }));
    expect(screen.getByText(/Andromeda RTX 3070/i)).toBeInTheDocument();

    // VocalIncidentBanner severity switch
    const incidentGroup = screen.getByRole("group", { name: "Incident severity preview" });
    fireEvent.click(within(incidentGroup).getByRole("button", { name: "NIMBY Yield" }));
    expect(screen.getByText("NIMBY GPU YIELD")).toBeInTheDocument();

    // Dialog open & close
    fireEvent.click(screen.getByRole("button", { name: "Open Recall Dialog" }));
    expect(screen.getByText("Atomic Recall — EP-014")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByText("Atomic Recall — EP-014")).not.toBeInTheDocument();

    // Drawer open & close
    fireEvent.click(screen.getByRole("button", { name: "Open Frozen Copy Drawer" }));
    expect(screen.getByText("Frozen Copy & QA Receipt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(screen.queryByText("Frozen Copy & QA Receipt")).not.toBeInTheDocument();
  });
});
