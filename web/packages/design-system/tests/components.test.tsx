import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Button,
  Card,
  CardStack,
  Dialog,
  Drawer,
  DropdownMenu,
  FilterChip,
  FocalPill,
  GlassSurface,
  HoldToConfirmButton,
  MaterialProvider,
  Meter,
  OpticsInspector,
  Popover,
  RemovableTag,
  STUDIO_ICONS,
  SoundToggle,
  SparklineChart,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  ToastProvider,
  Tooltip,
  TooltipGroup,
  VocalIncidentBanner,
  useToast,
} from "../src/lib/index.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.material;
  document.documentElement.removeAttribute("style");
  window.localStorage.clear();
});

describe("Button & HoldToConfirmButton", () => {
  it("renders all 6 variants, disabled state, and inline loading spinner", () => {
    const variants = ["primary", "solid", "glass", "outline", "ghost", "danger"] as const;
    render(
      <div>
        {variants.map((v) => (
          <Button key={v} variant={v}>
            btn-{v}
          </Button>
        ))}
        <Button loading>Saving</Button>
        <Button disabled>DisabledBtn</Button>
      </div>,
    );

    for (const v of variants) {
      expect(screen.getByRole("button", { name: `btn-${v}` })).toHaveAttribute("data-variant", v);
    }
    const loadingBtn = screen.getByRole("button", { name: "Saving" });
    expect(loadingBtn).toBeDisabled();
    expect(loadingBtn).toHaveAttribute("aria-busy", "true");
    expect(loadingBtn.querySelector(".lumen-spinner")).not.toBeNull();
    expect(screen.getByRole("button", { name: "DisabledBtn" })).toBeDisabled();
  });

  it("confirms after 2.0s continuous pointer hold and cancels cleanly on early release", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <HoldToConfirmButton
        label="Hold 2s: Approve"
        holdingLabel="Holding..."
        confirmedLabel="Approved"
        onConfirm={onConfirm}
        onCancelHold={onCancel}
      />,
    );

    const btn = screen.getByRole("button", { name: "Hold 2s: Approve" });

    // Early pointer release at 800ms cancels cleanly and snaps back
    fireEvent.pointerDown(btn, { button: 0, pointerType: "mouse" });
    expect(btn).toHaveAttribute("data-holding", "true");
    act(() => {
      vi.advanceTimersByTime(800);
    });
    fireEvent.pointerUp(btn);
    expect(btn).toHaveAttribute("data-holding", "false");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Full 2000ms continuous pointer hold confirms once
    fireEvent.pointerDown(btn, { button: 0, pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(btn).toHaveAttribute("data-confirmed", "true");
    expect(btn).toHaveAttribute("data-holding", "false");
  });

  it("supports Enter and Space keyboard hold, ignores key repeat, and cancels on early keyup", () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();

    render(<HoldToConfirmButton label="Hold Key" onConfirm={onConfirm} />);
    const btn = screen.getByRole("button", { name: "Hold Key" });

    // Early Space release at 500ms cancels
    fireEvent.keyDown(btn, { key: " ", repeat: false });
    expect(btn).toHaveAttribute("data-holding", "true");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.keyUp(btn, { key: " " });
    expect(btn).toHaveAttribute("data-holding", "false");
    expect(onConfirm).not.toHaveBeenCalled();

    // Full 2000ms Enter hold with OS repeat events ignored confirms once
    fireEvent.keyDown(btn, { key: "Enter", repeat: false });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    fireEvent.keyDown(btn, { key: "Enter", repeat: true });
    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(btn).toHaveAttribute("data-confirmed", "true");
  });
});

describe("Overlays, Tabs, Tooltips, and Toasts", () => {
  it("switches Tabs immediately and updates active panel", () => {
    render(
      <Tabs
        items={[
          { value: "queue", label: "Queue Tab", content: <div>Queue Content</div> },
          { value: "farm", label: "Farm Tab", content: <div>Farm Content</div> },
        ]}
      />,
    );

    expect(screen.getByText("Queue Content")).toBeInTheDocument();
    const farmTab = screen.getByRole("tab", { name: "Farm Tab" });
    fireEvent.click(farmTab);
    expect(farmTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Farm Content")).toBeInTheDocument();
  });

  it("opens and closes Dialog, Drawer, Popover, and DropdownMenu cleanly", () => {
    const onMenuAction = vi.fn();
    render(
      <div>
        <Dialog
          trigger={<Button>Open Modal</Button>}
          title="Confirm Recall"
          description="Withdraw queued slots."
        >
          <div>Recall body copy</div>
        </Dialog>

        <Drawer
          trigger={<Button>Open Sheet</Button>}
          title="Frozen Copy"
          description="Sealed SHA-256 metadata"
        >
          <div>Drawer body copy</div>
        </Drawer>

        <Popover trigger={<Button>Open Pop</Button>}>
          <div>Popover detail</div>
        </Popover>

        <DropdownMenu
          trigger={<Button>Open Menu</Button>}
          items={[{ id: "rebuild", label: "Rebuild Now", shortcut: "E", onSelect: onMenuAction }]}
        />

        <TooltipGroup delay={350} closeDelay={0}>
          <Tooltip content="Approve Daily">
            <Button>Hover Target</Button>
          </Tooltip>
        </TooltipGroup>
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Modal" }));
    expect(screen.getByText("Confirm Recall")).toBeInTheDocument();
    expect(screen.getByText("Recall body copy")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByText("Recall body copy")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open Sheet" }));
    expect(screen.getByText("Drawer body copy")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(screen.queryByText("Drawer body copy")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open Pop" }));
    expect(screen.getByText("Popover detail")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open Menu" }));
    fireEvent.click(screen.getByText("Rebuild Now"));
    expect(onMenuAction).toHaveBeenCalledTimes(1);
  });

  it("triggers a 5s Undo Toast via ToastProvider and invokes undo callback", () => {
    const onUndo = vi.fn();
    function Trigger() {
      const { showToast } = useToast();
      return (
        <Button
          onClick={() =>
            showToast({
              title: "Slot Booked",
              description: "Scheduled 19:00 IST",
              actionLabel: "Undo",
              onAction: onUndo,
            })
          }
        >
          Fire Toast
        </Button>
      );
    }

    render(
      <ToastProvider timeout={5000}>
        <Trigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Fire Toast" }));
    expect(screen.getByText("Slot Booked")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });
});

describe("Surfaces, Pills, DataDisplay, Icons & OpticsInspector", () => {
  it("renders CardStack, VocalIncidentBanner (4 structured lines), Table, Meter, Pills, and 28 icons", () => {
    const onInspect = vi.fn();
    const onFix = vi.fn();
    const onRemove = vi.fn();
    const onFilter = vi.fn();

    const { container } = render(
      <div>
        <GlassSurface surface="floating">Glass Box</GlassSurface>
        <Card variant="elevated">Elevated Card</Card>
        <StatusChip tone="ok" label="HEALTHY" />
        <FilterChip pressed={true} onPressedChange={onFilter}>
          Explainers
        </FilterChip>
        <RemovableTag label="@della" onRemove={onRemove} />
        <FocalPill>Command Anchor</FocalPill>
        <CardStack
          title="Della W52"
          subtitle="20:30 IST"
          badgeLabel="READY"
          itemCountLabel="18 Slides"
          onInspect={onInspect}
        />
        <VocalIncidentBanner
          severity="alarm"
          statusLabel="FLOW WAF HALT"
          whatBroke="Upstream visual WAF challenge"
          unaffectedScope="Live scheduled posts untouched"
          nextAutoStep="Paused until session refresh"
          actionLabel="Open Recovery"
          onAction={onFix}
        />
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Channel</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            <TableRow>
              <TableCell mono>Pointstat</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Meter label="RAM" value={4} max={8} segments={10} tone="ok" />
        <SoundToggle />
        <div>
          {STUDIO_ICONS.map(({ name, Component }) => (
            <Component key={name} data-icon={name} />
          ))}
        </div>
      </div>,
    );

    expect(container.querySelectorAll("[data-stack-plate]").length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: /Della W52/ }));
    expect(onInspect).toHaveBeenCalledTimes(1);

    expect(screen.getByText("What broke")).toBeInTheDocument();
    expect(screen.getByText("Unaffected scope")).toBeInTheDocument();
    expect(screen.getByText("Next automatic step")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Recovery" }));
    expect(onFix).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Remove @della" }));
    expect(onRemove).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Explainers" }));
    expect(onFilter).toHaveBeenCalledWith(false);

    expect(screen.getByRole("meter", { name: "RAM" })).toHaveAttribute("aria-valuenow", "4");
    expect(container.querySelectorAll(".lumen-meter-seg[data-fill='ok']").length).toBe(5);

    const svgs = container.querySelectorAll("svg[data-icon]");
    expect(svgs.length).toBe(28);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute("viewBox", "0 0 24 24");
      expect(svg).toHaveAttribute("stroke-width", "1.5");
    }
  });

  it("switches solid, frosted, liquid and all 5 presets live via OpticsInspector", () => {
    render(
      <MaterialProvider defaultPreset="obsidian" persist={false}>
        <OpticsInspector />
      </MaterialProvider>,
    );

    expect(document.documentElement.dataset.material).toBe("liquid");

    for (const [label, expectedMode] of [
      ["Smoked", "frosted"],
      ["Capsule", "frosted"],
      ["Prism", "liquid"],
      ["Solid", "solid"],
      ["Obsidian", "liquid"],
    ] as const) {
      const buttons = screen.getAllByRole("button", { name: label });
      fireEvent.click(buttons[buttons.length - 1]!);
      expect(document.documentElement.dataset.material).toBe(expectedMode);
    }
  });

  it("renders SparklineChart with max 2 tokenized series, tabular-nums legend, and accessible <title>", () => {
    const { container } = render(
      <SparklineChart
        title="30-Day Views vs Est. Revenue"
        summary="Views +42.0% · Revenue +38.5%"
        series={[
          { label: "Views", values: [12000, 14800, 16200, 17040] },
          { label: "Est. Revenue", values: [18.5, 21.0, 24.4, 25.6], formatValue: (v) => `$${v.toFixed(2)}` },
          { label: "Ignored Third", values: [1, 2, 3, 4] },
        ]}
      />,
    );

    const svg = screen.getByRole("img", { name: "30-Day Views vs Est. Revenue" });
    expect(svg).toHaveAttribute("viewBox", "0 0 240 68");
    expect(svg.querySelector("title")?.textContent).toBe("30-Day Views vs Est. Revenue");

    const groups = container.querySelectorAll("g[data-sparkline-series]");
    expect(groups.length).toBe(2);
    expect(screen.queryByText("Ignored Third")).not.toBeInTheDocument();

    const polylines = container.querySelectorAll("svg polyline");
    expect(polylines.length).toBe(2);
    expect(polylines[0]).toHaveAttribute("stroke", "var(--signal-active)");
    expect(polylines[1]).toHaveAttribute("stroke", "var(--signal-ok)");

    expect(svg.querySelector("desc")?.textContent).toBe("Views +42.0% · Revenue +38.5%");
    expect(container.querySelector(".lumen-sparkline-summary")?.textContent).toBe(
      "Views +42.0% · Revenue +38.5%",
    );
    expect(screen.getByText("$25.60")).toBeInTheDocument();
  });
});
