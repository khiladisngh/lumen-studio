import {
  Button,
  ChevronRightIcon,
  ClockIcon,
  FilmIcon,
  LayersIcon,
  LockIcon,
  OpticsInspector,
  Popover,
  PrismLensIcon,
  SearchIcon,
  ServerIcon,
  SlidersIcon,
  SoundToggle,
  StatusChip,
  TerminalIcon,
  UnlockIcon,
  VocalIncidentBanner,
  isReducedMotionPreferred,
  playSound,
  type IconProps,
} from "@lumen/design-system";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { Outlet, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi, studioApi } from "../api/client";
import { selectConsoleIncidents } from "../api/incidents";
import { useStudioEventStream } from "../api/sse";
import { ShowrunnerDrawer, type GuidedMcpToolName } from "../components/ShowrunnerDrawer";
import "./shell.css";

interface NavItem {
  to: string;
  label: string;
  shortLabel: string;
  Icon: ComponentType<IconProps>;
  showBadge?: boolean;
}

export const DESKTOP_NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "Home", shortLabel: "Home", Icon: PrismLensIcon },
  { to: "/dailies", label: "Dailies", shortLabel: "Dailies", Icon: FilmIcon, showBadge: true },
  { to: "/studios", label: "Studios & Bibles", shortLabel: "Studios", Icon: LayersIcon },
  { to: "/farm", label: "Farm & Agents", shortLabel: "Farm", Icon: ServerIcon },
  { to: "/publish", label: "Publish & Measure", shortLabel: "Publish", Icon: ClockIcon },
  { to: "/design-system", label: "Design System", shortLabel: "Design", Icon: SlidersIcon },
];

export const MOBILE_NAV_ITEMS: readonly NavItem[] = [
  DESKTOP_NAV_ITEMS[0]!,
  DESKTOP_NAV_ITEMS[1]!,
  DESKTOP_NAV_ITEMS[3]!,
  DESKTOP_NAV_ITEMS[4]!,
];

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void) => { finished: Promise<void> };
};

export function focusPageHeading(): void {
  if (typeof document === "undefined") return;
  const heading =
    document.querySelector<HTMLElement>("[data-page-heading]") ??
    document.querySelector<HTMLElement>("h1");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) {
    heading.setAttribute("tabindex", "-1");
  }
  heading.focus({ preventScroll: true });
}

export function navigateWithViewTransition(navigate: NavigateFunction, to: string): void {
  const doc = typeof document !== "undefined" ? (document as DocumentWithViewTransition) : null;
  if (doc && typeof doc.startViewTransition === "function" && !isReducedMotionPreferred()) {
    const transition = doc.startViewTransition(() => {
      flushSync(() => {
        navigate(to);
      });
    });
    void transition.finished.then(() => {
      focusPageHeading();
    });
    return;
  }

  flushSync(() => {
    navigate(to);
  });
  focusPageHeading();
}

export interface AppShellContextValue {
  openShowrunner: (tool?: GuidedMcpToolName) => void;
  closeShowrunner: () => void;
}

const AppShellContext = createContext<AppShellContextValue>({
  openShowrunner: () => {},
  closeShowrunner: () => {},
});

export function useAppShell(): AppShellContextValue {
  return useContext(AppShellContext);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    studioToken,
    actor,
    authError,
    isAuthenticated,
    isSandboxPreview,
    openSessionModal,
  } = useAuth();

  const [railExpanded, setRailExpanded] = useState(false);
  const [showrunnerOpen, setShowrunnerOpen] = useState(false);
  const [showrunnerTool, setShowrunnerTool] = useState<GuidedMcpToolName>("list_studios");
  const prevPathRef = useRef(location.pathname);

  const openShowrunner = useCallback((tool?: GuidedMcpToolName) => {
    if (tool) {
      setShowrunnerTool(tool);
    }
    setShowrunnerOpen(true);
  }, []);

  const closeShowrunner = useCallback(() => {
    setShowrunnerOpen(false);
  }, []);

  const shellContextValue = useMemo<AppShellContextValue>(
    () => ({ openShowrunner, closeShowrunner }),
    [closeShowrunner, openShowrunner],
  );

  const sse = useStudioEventStream(studioToken, isAuthenticated);

  const ordersQuery = useQuery({
    queryKey: queryKeys.orders({ limit: 50 }),
    queryFn: ({ signal }) => studioApi.listOrders({ limit: 50 }, { signal }),
    enabled: isAuthenticated,
    staleTime: 15_000,
  });

  const farmQuery = useQuery({
    queryKey: queryKeys.farmStatus,
    queryFn: ({ signal }) => studioApi.getFarmStatus({ signal }),
    enabled: isAuthenticated,
    staleTime: 15_000,
  });

  const routesQuery = useQuery({
    queryKey: queryKeys.agentRoutes(),
    queryFn: ({ signal }) => studioApi.getAgentRoutes(undefined, { signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const socialChannelsQuery = useQuery({
    queryKey: queryKeys.socialChannels,
    queryFn: ({ signal }) => socialApi.listChannels({ signal }),
    enabled: isAuthenticated,
    retry: false,
    staleTime: 60_000,
  });

  const summary = useMemo(
    () =>
      selectConsoleIncidents({
        orders: ordersQuery.data,
        farmStatus: farmQuery.data,
        agentRoutes: routesQuery.data,
        socialUnconfigured: isAuthenticated && isSocialUnconfiguredError(socialChannelsQuery.error),
      }),
    [
      farmQuery.data,
      isAuthenticated,
      ordersQuery.data,
      routesQuery.data,
      socialChannelsQuery.error,
    ],
  );

  // Move focus to the destination page heading on programmatic/browser route changes.
  useEffect(() => {
    if (prevPathRef.current !== location.pathname) {
      prevPathRef.current = location.pathname;
      focusPageHeading();
    }
  }, [location.pathname]);

  // Global Cmd+K / Ctrl+K and "/" shortcuts for the Showrunner /mcp drawer.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShowrunnerOpen((open) => !open);
        return;
      }
      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        setShowrunnerOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const go = useCallback(
    (to: string, event?: MouseEvent<HTMLAnchorElement>) => {
      if (event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
      }
      playSound("select");
      if (location.pathname !== to) {
        navigateWithViewTransition(navigate, to);
      } else {
        focusPageHeading();
      }
    },
    [location.pathname, navigate],
  );

  const activeNav =
    DESKTOP_NAV_ITEMS.find((item) =>
      item.to === "/" ? location.pathname === "/" : location.pathname.startsWith(item.to),
    ) ?? DESKTOP_NAV_ITEMS[0]!;

  const isDesignWorkbench = location.pathname.startsWith("/design-system");

  return (
    <AppShellContext.Provider value={shellContextValue}>
      {/* 3-Orb Ambient Aura (mood-reactive, prefers-reduced-motion compliant) */}
      <div
        className="shell-ambient"
        data-mood={summary.mood}
        data-testid="shell-ambient"
        aria-hidden="true"
      >
        <div className="shell-orb shell-orb-key" />
        <div className="shell-orb shell-orb-cool" />
        <div className="shell-orb shell-orb-warm" />
      </div>

      <div className="shell-root">
        {/* Desktop Collapsible Left Glass Rail (4rem -> 14.5rem) */}
        <aside
          aria-label="Primary navigation"
          data-surface="floating"
          data-lumen-lens="off"
          data-expanded={railExpanded ? "true" : "false"}
          className="shell-rail"
        >
          <div className="shell-rail-top">
            <div className="shell-rail-brand">
              <a
                href="/"
                className="shell-rail-brand-mark"
                aria-label="Lumen Studio Home"
                onClick={(e) => go("/", e)}
              >
                <PrismLensIcon size={20} />
                <span className="shell-rail-brand-text">Lumen Studio</span>
              </a>
              <button
                type="button"
                className="shell-rail-toggle"
                aria-expanded={railExpanded}
                aria-label={railExpanded ? "Collapse navigation rail" : "Expand navigation rail"}
                onClick={() => {
                  playSound("select");
                  setRailExpanded((v) => !v);
                }}
              >
                <span className="shell-rail-toggle-icon">
                  <ChevronRightIcon size={16} />
                </span>
              </button>
            </div>

            <nav className="shell-rail-nav" aria-label="Console sections">
              {DESKTOP_NAV_ITEMS.map((item) => {
                const isActive =
                  item.to === "/"
                    ? location.pathname === "/"
                    : location.pathname.startsWith(item.to);
                return (
                  <a
                    key={item.to}
                    href={item.to}
                    aria-current={isActive ? "page" : undefined}
                    aria-label={item.label}
                    title={railExpanded ? undefined : item.label}
                    className="shell-rail-link"
                    onClick={(e) => go(item.to, e)}
                  >
                    <item.Icon size={20} />
                    <span className="shell-rail-label">{item.label}</span>
                    {item.showBadge && summary.pendingDailiesCount > 0 ? (
                      <span
                        className="shell-rail-badge"
                        data-testid="dailies-badge"
                        aria-label={`${summary.pendingDailiesCount} pending dailies`}
                      >
                        {summary.pendingDailiesCount}
                      </span>
                    ) : null}
                  </a>
                );
              })}
            </nav>
          </div>

          <div className="shell-rail-footer">
            <button
              type="button"
              className="shell-rail-link"
              aria-label="Showrunner command palette (Cmd+K)"
              title={railExpanded ? undefined : "Showrunner Cmd+K"}
              onClick={() => {
                playSound("select");
                openShowrunner();
              }}
            >
              <TerminalIcon size={20} />
              <span className="shell-rail-label">Showrunner</span>
              <span className="lumen-keycap shell-rail-shortcut">Cmd+K</span>
            </button>
          </div>
        </aside>

        {/* Main Column */}
        <div className="shell-column">
          {/* Compact 56px Top Header */}
          <header
            data-surface="floating"
            data-lumen-lens="off"
            className="shell-header"
          >
            <div className="shell-header-left">
              <span className="shell-header-title">{activeNav.label}</span>
              {isSandboxPreview ? (
                <StatusChip
                  tone="caution"
                  label={SANDBOX_PREVIEW_LABEL}
                  className="shell-header-sandbox"
                />
              ) : authError ? (
                <StatusChip
                  tone="alarm"
                  label={`Session Rejected (${authError.status})`}
                  className="shell-header-sandbox"
                />
              ) : (
                <StatusChip
                  tone={sse.connectionState === "live" ? "ok" : "active"}
                  label={
                    sse.connectionState === "live"
                      ? `Live SSE · seq ${sse.lastSeq}`
                      : `Stream: ${sse.connectionState}`
                  }
                  mono
                  className="shell-header-sandbox"
                />
              )}
            </div>

            <div className="shell-header-actions">
              <Button
                variant="outline"
                size="sm"
                className="shell-header-icon-btn"
                aria-label="Open Showrunner Cmd+K"
                leadingIcon={<SearchIcon size={15} />}
                onClick={() => {
                  playSound("select");
                  openShowrunner();
                }}
              >
                <span className="shell-header-cmdk-label">Cmd+K</span>
              </Button>

              <SoundToggle size="sm" className="shell-header-sound" />

              <Popover
                align="end"
                className="shell-optics-popover"
                trigger={
                  <Button
                    variant="outline"
                    size="sm"
                    className="shell-header-icon-btn"
                    aria-label="Open Optics Inspector"
                    leadingIcon={<SlidersIcon size={15} />}
                  >
                    <span className="shell-header-optics-label">Optics</span>
                  </Button>
                }
              >
                <OpticsInspector />
              </Popover>

              <Button
                variant={isAuthenticated ? "glass" : "primary"}
                size="sm"
                leadingIcon={isAuthenticated ? <UnlockIcon size={15} /> : <LockIcon size={15} />}
                onClick={openSessionModal}
              >
                {actor ? actor.actor_id : "Session"}
              </Button>
            </div>
          </header>

          {/* Compact Mobile Sandbox Strip (<768px) */}
          {isSandboxPreview ? (
            <div className="shell-sandbox-strip">
              <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
            </div>
          ) : null}

          {/* Pinned Top Vocal Incident Banner when Degraded */}
          {summary.topIncident ? (
            <div className="shell-incident-slot" data-testid="shell-incident-banner">
              <VocalIncidentBanner
                severity={summary.topIncident.severity}
                statusLabel={summary.topIncident.statusLabel}
                whatBroke={summary.topIncident.whatBroke}
                unaffectedScope={summary.topIncident.unaffectedScope}
                nextAutoStep={summary.topIncident.nextAutoStep}
                actionLabel={summary.topIncident.actionLabel}
                onAction={() => go(summary.topIncident!.actionRoute)}
              />
            </div>
          ) : null}

          {/* Route Outlet (avoids nested <main> on DesignSystemGallery) */}
          {isDesignWorkbench ? (
            <div className="shell-main shell-main-workbench">
              <Outlet />
            </div>
          ) : (
            <main id="main-content" className="shell-main">
              <Outlet />
            </main>
          )}
        </div>
      </div>

      {/* Bottom-Right All Green Pill when Healthy (no active incidents) */}
      {summary.topIncident === null ? (
        <div
          data-surface="floating"
          data-lumen-lens="off"
          data-testid="shell-all-green-pill"
          className="shell-health-pill"
        >
          <StatusChip
            tone={summary.mood === "rendering" ? "active" : "ok"}
            label={
              summary.mood === "rendering"
                ? `Rendering · ${summary.activeRenderCount} active`
                : "All Green"
            }
          />
        </div>
      ) : null}

      {/* Mobile Floating Bottom Glass Capsule (<768px, >=44x44px tap targets, 4 tabs) */}
      <nav
        aria-label="Mobile navigation"
        data-surface="floating"
        data-lumen-lens="off"
        className="shell-mobile-capsule"
      >
        {MOBILE_NAV_ITEMS.map((item) => {
          const isActive =
            item.to === "/"
              ? location.pathname === "/"
              : location.pathname.startsWith(item.to);
          return (
            <a
              key={item.to}
              href={item.to}
              aria-current={isActive ? "page" : undefined}
              className="shell-mobile-tab"
              onClick={(e) => go(item.to, e)}
            >
              <item.Icon size={18} />
              <span>{item.shortLabel}</span>
              {item.showBadge && summary.pendingDailiesCount > 0 ? (
                <span className="shell-mobile-badge" aria-hidden="true">
                  {summary.pendingDailiesCount}
                </span>
              ) : null}
            </a>
          );
        })}
      </nav>

      {/* Global Showrunner /mcp Drawer (Cmd+K, /, Rail, Header, Home FocalPill) */}
      <ShowrunnerDrawer
        open={showrunnerOpen}
        onOpenChange={setShowrunnerOpen}
        initialTool={showrunnerTool}
        onNavigate={(to) => go(to)}
      />
    </AppShellContext.Provider>
  );
}
