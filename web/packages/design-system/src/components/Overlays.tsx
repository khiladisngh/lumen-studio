"use client";

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Toast as BaseToast } from "@base-ui/react/toast";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import clsx from "clsx";
import { useCallback, type ReactElement, type ReactNode } from "react";

import { CloseIcon, UndoIcon } from "../icons/index.js";
import { playSound } from "../lib/sound.js";
import { Button } from "./Button.js";

// ---------------------------------------------------------------------------------------------
// Dialog (0.95 -> 1 + 8px entry, never scale(0))

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

export function Dialog({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  className,
}: DialogProps) {
  const handleOpenChange = useCallback(
    (next: boolean) => {
      playSound(next ? "dialogOpen" : "dialogClose");
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  return (
    <BaseDialog.Root open={open} defaultOpen={defaultOpen} onOpenChange={handleOpenChange}>
      {trigger ? <BaseDialog.Trigger render={trigger} /> : null}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="lumen-overlay-backdrop" />
        <BaseDialog.Popup
          data-surface="floating"
          className={clsx("lumen-dialog-popup", className)}
        >
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "var(--p-space-4)",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
              <BaseDialog.Title
                style={{
                  margin: 0,
                  fontSize: "var(--p-text-section)",
                  fontWeight: 600,
                  lineHeight: 1.35,
                  color: "var(--ink-primary)",
                }}
              >
                {title}
              </BaseDialog.Title>
              {description ? (
                <BaseDialog.Description
                  style={{
                    margin: 0,
                    fontSize: "var(--p-text-body)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {description}
                </BaseDialog.Description>
              ) : null}
            </div>
            <BaseDialog.Close
              render={
                <Button variant="ghost" size="icon" aria-label="Close dialog">
                  <CloseIcon size={16} />
                </Button>
              }
            />
          </div>
          <div style={{ marginTop: "var(--p-space-5)" }}>{children}</div>
          {footer ? (
            <div
              style={{
                marginTop: "var(--p-space-5)",
                display: "flex",
                justifyContent: "flex-end",
                gap: "var(--p-space-3)",
                flexWrap: "wrap",
              }}
            >
              {footer}
            </div>
          ) : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Slide-Over Right Drawer (380ms --p-ease-drawer)

export interface DrawerProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

export function Drawer({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  children,
  footer,
  className,
}: DrawerProps) {
  const handleOpenChange = useCallback(
    (next: boolean) => {
      playSound(next ? "drawerOpen" : "drawerClose");
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  return (
    <BaseDialog.Root open={open} defaultOpen={defaultOpen} onOpenChange={handleOpenChange}>
      {trigger ? <BaseDialog.Trigger render={trigger} /> : null}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="lumen-overlay-backdrop" />
        <BaseDialog.Popup
          data-surface="floating"
          className={clsx("lumen-drawer-popup", className)}
        >
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "var(--p-space-4)",
              paddingBottom: "var(--p-space-4)",
              borderBottom: "1px solid var(--hairline-subtle)",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
              <BaseDialog.Title
                style={{
                  margin: 0,
                  fontSize: "var(--p-text-section)",
                  fontWeight: 600,
                  lineHeight: 1.35,
                  color: "var(--ink-primary)",
                }}
              >
                {title}
              </BaseDialog.Title>
              {description ? (
                <BaseDialog.Description
                  style={{
                    margin: 0,
                    fontSize: "var(--p-text-body)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {description}
                </BaseDialog.Description>
              ) : null}
            </div>
            <BaseDialog.Close
              render={
                <Button variant="ghost" size="icon" aria-label="Close drawer">
                  <CloseIcon size={16} />
                </Button>
              }
            />
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>{children}</div>
          {footer ? (
            <div
              style={{
                paddingTop: "var(--p-space-4)",
                borderTop: "1px solid var(--hairline-subtle)",
                display: "flex",
                justifyContent: "flex-end",
                gap: "var(--p-space-3)",
              }}
            >
              {footer}
            </div>
          ) : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Origin-Aware Popover (140ms)

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  children: ReactNode;
  className?: string;
}

export function Popover({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  side = "bottom",
  align = "end",
  children,
  className,
}: PopoverProps) {
  return (
    <BasePopover.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner
          side={side}
          align={align}
          sideOffset={8}
          className="lumen-popover-positioner"
        >
          <BasePopover.Popup
            data-surface="floating"
            className={clsx("lumen-popover-popup", className)}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// DropdownMenu (0ms snap-open)

export interface DropdownMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface DropdownMenuProps {
  trigger: ReactElement;
  items: readonly DropdownMenuItem[];
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
}

export function DropdownMenu({
  trigger,
  items,
  side = "bottom",
  align = "end",
  className,
}: DropdownMenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          side={side}
          align={align}
          sideOffset={8}
          className="lumen-menu-positioner"
        >
          <BaseMenu.Popup
            data-surface="floating"
            className={clsx("lumen-menu-popup", className)}
          >
            {items.map((item) => (
              <BaseMenu.Item
                key={item.id}
                disabled={item.disabled}
                data-danger={item.danger ? "true" : undefined}
                className="lumen-menu-item"
                onClick={() => {
                  playSound("select");
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                {item.shortcut ? <span className="lumen-keycap">{item.shortcut}</span> : null}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Tabs (0ms instant triage switch)

export interface TabItem {
  value: string;
  label: string;
  content: ReactNode;
}

export interface TabsProps {
  items: readonly TabItem[];
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  ariaLabel?: string;
  className?: string;
}

export function Tabs({
  items,
  defaultValue,
  value,
  onValueChange,
  ariaLabel = "Tabs",
  className,
}: TabsProps) {
  const initial = defaultValue ?? items[0]?.value;
  return (
    <BaseTabs.Root
      defaultValue={value === undefined ? initial : undefined}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") {
          playSound("select");
          onValueChange?.(next);
        }
      }}
      className={className}
    >
      <BaseTabs.List aria-label={ariaLabel} className="lumen-tabs-list">
        {items.map((item) => (
          <BaseTabs.Tab key={item.value} value={item.value} className="lumen-tabs-tab">
            {item.label}
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      {items.map((item) => (
        <BaseTabs.Panel key={item.value} value={item.value} className="lumen-tabs-panel">
          {item.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Instant-Skip Tooltip Group (350ms initial delay -> 0ms sibling switch)

export interface TooltipGroupProps {
  /** Initial hover delay in ms before the first tooltip opens (defaults to 350ms). */
  delay?: number;
  closeDelay?: number;
  children: ReactNode;
}

export function TooltipGroup({ delay = 350, closeDelay = 0, children }: TooltipGroupProps) {
  return (
    <BaseTooltip.Provider delay={delay} closeDelay={closeDelay}>
      {children}
    </BaseTooltip.Provider>
  );
}

export interface TooltipProps {
  content: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}

export function Tooltip({ content, side = "top", children }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={8} className="lumen-tooltip-positioner">
          <BaseTooltip.Popup data-surface="floating" className="lumen-tooltip-popup">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// ToastProvider & useToast (5.0s hover/focus-pausing Undo toast)

export interface ToastInput {
  title: string;
  description?: string;
  timeout?: number;
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastData {
  actionLabel?: string;
  onAction?: () => void;
}

function ToastList() {
  const { toasts, close } = BaseToast.useToastManager<ToastData>();
  return (
    <BaseToast.Portal>
      <BaseToast.Viewport className="lumen-toast-viewport" aria-label="Notifications">
        {toasts.map((toast) => (
          <BaseToast.Root
            key={toast.id}
            toast={toast}
            data-surface="floating"
            className="lumen-toast-root"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)", minWidth: 0 }}>
              {toast.title ? (
                <BaseToast.Title
                  style={{
                    fontSize: "var(--p-text-body)",
                    fontWeight: 600,
                    color: "var(--ink-primary)",
                  }}
                >
                  {toast.title}
                </BaseToast.Title>
              ) : null}
              {toast.description ? (
                <BaseToast.Description
                  style={{
                    fontSize: "var(--p-text-label)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {toast.description}
                </BaseToast.Description>
              ) : null}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexShrink: 0 }}>
              {toast.data?.actionLabel && toast.data.onAction ? (
                <BaseToast.Action
                  render={
                    <Button
                      variant="primary"
                      size="sm"
                      leadingIcon={<UndoIcon size={14} />}
                      onClick={() => {
                        playSound("undo");
                        toast.data?.onAction?.();
                        close(toast.id);
                      }}
                    >
                      {toast.data.actionLabel}
                    </Button>
                  }
                />
              ) : null}
              <BaseToast.Close
                render={
                  <Button variant="ghost" size="icon" aria-label="Dismiss notification">
                    <CloseIcon size={14} />
                  </Button>
                }
              />
            </div>
          </BaseToast.Root>
        ))}
      </BaseToast.Viewport>
    </BaseToast.Portal>
  );
}

export interface ToastProviderProps {
  /** Auto-dismiss timeout in ms (defaults to 5000ms; pauses cleanly on hover/focus). */
  timeout?: number;
  limit?: number;
  children: ReactNode;
}

export function ToastProvider({ timeout = 5000, limit = 3, children }: ToastProviderProps) {
  return (
    <BaseToast.Provider timeout={timeout} limit={limit}>
      {children}
      <ToastList />
    </BaseToast.Provider>
  );
}

export function useToast() {
  const manager = BaseToast.useToastManager<ToastData>();
  const showToast = useCallback(
    (input: ToastInput) => {
      playSound("success");
      return manager.add({
        title: input.title,
        description: input.description,
        timeout: input.timeout ?? 5000,
        data: {
          actionLabel: input.actionLabel,
          onAction: input.onAction,
        },
      });
    },
    [manager],
  );

  return {
    toasts: manager.toasts,
    showToast,
    closeToast: manager.close,
  };
}
