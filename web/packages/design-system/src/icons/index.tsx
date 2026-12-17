import type { ComponentType, SVGProps } from "react";

export interface IconProps extends SVGProps<SVGSVGElement> {
  /** Pixel width and height of the icon glyph (defaults to 20). */
  size?: number;
  /** Accessible label; when omitted, icon is marked `aria-hidden="true"`. */
  title?: string;
}

function createIcon(
  displayName: string,
  renderPaths: () => React.ReactNode,
): ComponentType<IconProps> {
  function StudioIcon({ size = 20, title, className, ...props }: IconProps) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={title ? undefined : true}
        role={title ? "img" : undefined}
        aria-label={title}
        className={className}
        {...props}
      >
        {title ? <title>{title}</title> : null}
        {renderPaths()}
      </svg>
    );
  }
  StudioIcon.displayName = displayName;
  return StudioIcon;
}

export const CheckIcon = createIcon("CheckIcon", () => (
  <path d="M4.5 12.5L9.5 17.5L19.5 7.5" />
));

export const CloseIcon = createIcon("CloseIcon", () => (
  <>
    <path d="M6 6L18 18" />
    <path d="M18 6L6 18" />
  </>
));

export const PlusIcon = createIcon("PlusIcon", () => (
  <>
    <path d="M12 5V19" />
    <path d="M5 12H19" />
  </>
));

export const MinusIcon = createIcon("MinusIcon", () => (
  <path d="M5 12H19" />
));

export const ChevronRightIcon = createIcon("ChevronRightIcon", () => (
  <path d="M9 5.5L15.5 12L9 18.5" />
));

export const ChevronDownIcon = createIcon("ChevronDownIcon", () => (
  <path d="M5.5 9L12 15.5L18.5 9" />
));

export const ArrowRightIcon = createIcon("ArrowRightIcon", () => (
  <>
    <path d="M5 12H19" />
    <path d="M13 6L19 12L13 18" />
  </>
));

export const SearchIcon = createIcon("SearchIcon", () => (
  <>
    <circle cx="10.75" cy="10.75" r="6.75" />
    <path d="M15.75 15.75L20.25 20.25" />
  </>
));

export const CopyIcon = createIcon("CopyIcon", () => (
  <>
    <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
    <path d="M15.5 8.5V6C15.5 4.895 14.605 4 13.5 4H6C4.895 4 4 4.895 4 6V13.5C4 14.605 4.895 15.5 6 15.5H8.5" />
  </>
));

export const UndoIcon = createIcon("UndoIcon", () => (
  <>
    <path d="M8.5 7.5L4 12L8.5 16.5" />
    <path d="M4.5 12H14.5C17.538 12 20 14.462 20 17.5V18" />
  </>
));

export const RefreshIcon = createIcon("RefreshIcon", () => (
  <>
    <path d="M19.5 12A7.5 7.5 0 1 1 17.25 6.65" />
    <path d="M19.5 4.5V8.5H15.5" />
  </>
));

export const AlertTriangleIcon = createIcon("AlertTriangleIcon", () => (
  <>
    <path d="M12 4.25L20.5 19H3.5L12 4.25Z" />
    <path d="M12 9.5V13.5" />
    <path d="M12 16.5H12.01" />
  </>
));

export const ShieldIcon = createIcon("ShieldIcon", () => (
  <path d="M12 3.5L19 6.25V12.25C19 16.4 16.05 19.65 12 20.75C7.95 19.65 5 16.4 5 12.25V6.25L12 3.5Z" />
));

export const SlidersIcon = createIcon("SlidersIcon", () => (
  <>
    <path d="M4 7H9" />
    <path d="M13 7H20" />
    <circle cx="11" cy="7" r="2" />
    <path d="M4 17H13" />
    <path d="M17 17H20" />
    <circle cx="15" cy="17" r="2" />
  </>
));

export const LayersIcon = createIcon("LayersIcon", () => (
  <>
    <path d="M12 4L20 8.5L12 13L4 8.5L12 4Z" />
    <path d="M4 12.5L12 17L20 12.5" />
    <path d="M4 16.5L12 21L20 16.5" />
  </>
));

export const PrismLensIcon = createIcon("PrismLensIcon", () => (
  <>
    <path d="M12 3.75L20.25 18.25H3.75L12 3.75Z" />
    <path d="M12 3.75V18.25" />
    <path d="M7.8 11.25H16.2" />
  </>
));

export const VolumeOnIcon = createIcon("VolumeOnIcon", () => (
  <>
    <path d="M4.5 9.5H8L13 5.5V18.5L8 14.5H4.5V9.5Z" />
    <path d="M16.25 9.25C17.4 10.4 17.4 13.6 16.25 14.75" />
    <path d="M18.75 6.75C21.1 9.1 21.1 14.9 18.75 17.25" />
  </>
));

export const VolumeOffIcon = createIcon("VolumeOffIcon", () => (
  <>
    <path d="M4.5 9.5H8L13 5.5V18.5L8 14.5H4.5V9.5Z" />
    <path d="M16.5 9.5L20.5 13.5" />
    <path d="M20.5 9.5L16.5 13.5" />
  </>
));

export const PlayIcon = createIcon("PlayIcon", () => (
  <path d="M7.5 5.5L18.5 12L7.5 18.5V5.5Z" />
));

export const FilmIcon = createIcon("FilmIcon", () => (
  <>
    <rect x="4" y="4.5" width="16" height="15" rx="2" />
    <path d="M8 4.5V19.5" />
    <path d="M16 4.5V19.5" />
    <path d="M4 9.5H8" />
    <path d="M4 14.5H8" />
    <path d="M16 9.5H20" />
    <path d="M16 14.5H20" />
  </>
));

export const ServerIcon = createIcon("ServerIcon", () => (
  <>
    <rect x="4" y="4.5" width="16" height="6.25" rx="1.5" />
    <rect x="4" y="13.25" width="16" height="6.25" rx="1.5" />
    <path d="M7.5 7.625H7.51" />
    <path d="M7.5 16.375H7.51" />
  </>
));

export const TerminalIcon = createIcon("TerminalIcon", () => (
  <>
    <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2" />
    <path d="M7.75 9.5L10.75 12L7.75 14.5" />
    <path d="M12.5 14.5H16.25" />
  </>
));

export const ClockIcon = createIcon("ClockIcon", () => (
  <>
    <circle cx="12" cy="12" r="8.25" />
    <path d="M12 7.75V12L15 13.75" />
  </>
));

export const LockIcon = createIcon("LockIcon", () => (
  <>
    <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
    <path d="M8.5 10.5V7.5A3.5 3.5 0 0 1 15.5 7.5V10.5" />
  </>
));

export const UnlockIcon = createIcon("UnlockIcon", () => (
  <>
    <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
    <path d="M8.5 10.5V7.5A3.5 3.5 0 0 1 15.1 6" />
  </>
));

export const EyeIcon = createIcon("EyeIcon", () => (
  <>
    <path d="M2.75 12C4.65 8.1 8.05 6 12 6C15.95 6 19.35 8.1 21.25 12C19.35 15.9 15.95 18 12 18C8.05 18 4.65 15.9 2.75 12Z" />
    <circle cx="12" cy="12" r="2.75" />
  </>
));

export const MoreHorizontalIcon = createIcon("MoreHorizontalIcon", () => (
  <>
    <circle cx="6.25" cy="12" r="1.25" />
    <circle cx="12" cy="12" r="1.25" />
    <circle cx="17.75" cy="12" r="1.25" />
  </>
));

export const TrashIcon = createIcon("TrashIcon", () => (
  <>
    <path d="M4.5 6.75H19.5" />
    <path d="M9.25 6.75V4.75H14.75V6.75" />
    <path d="M6.75 6.75L7.5 19.25H16.5L17.25 6.75" />
    <path d="M10.25 10.5V15.75" />
    <path d="M13.75 10.5V15.75" />
  </>
));

export interface StudioIconEntry {
  name: string;
  label: string;
  Component: ComponentType<IconProps>;
}

/** Canonical 28-glyph 1.5px stroke icon sheet for Lumen Studio v2. */
export const STUDIO_ICONS: readonly StudioIconEntry[] = [
  { name: "check", label: "Approve", Component: CheckIcon },
  { name: "close", label: "Close", Component: CloseIcon },
  { name: "plus", label: "Add", Component: PlusIcon },
  { name: "minus", label: "Remove", Component: MinusIcon },
  { name: "chevron-right", label: "Expand", Component: ChevronRightIcon },
  { name: "chevron-down", label: "Dropdown", Component: ChevronDownIcon },
  { name: "arrow-right", label: "Dispatch", Component: ArrowRightIcon },
  { name: "search", label: "Search", Component: SearchIcon },
  { name: "copy", label: "Copy", Component: CopyIcon },
  { name: "undo", label: "Undo", Component: UndoIcon },
  { name: "refresh", label: "Rebuild", Component: RefreshIcon },
  { name: "alert-triangle", label: "Incident", Component: AlertTriangleIcon },
  { name: "shield", label: "Slot Shield", Component: ShieldIcon },
  { name: "sliders", label: "Optics", Component: SlidersIcon },
  { name: "layers", label: "Card Stack", Component: LayersIcon },
  { name: "prism-lens", label: "Refraction", Component: PrismLensIcon },
  { name: "volume-on", label: "Audio On", Component: VolumeOnIcon },
  { name: "volume-off", label: "Audio Off", Component: VolumeOffIcon },
  { name: "play", label: "Preview", Component: PlayIcon },
  { name: "film", label: "Dailies", Component: FilmIcon },
  { name: "server", label: "VFX Node", Component: ServerIcon },
  { name: "terminal", label: "MCP Console", Component: TerminalIcon },
  { name: "clock", label: "IST Slot", Component: ClockIcon },
  { name: "lock", label: "Frozen", Component: LockIcon },
  { name: "unlock", label: "Editable", Component: UnlockIcon },
  { name: "eye", label: "Inspect", Component: EyeIcon },
  { name: "more-horizontal", label: "Actions", Component: MoreHorizontalIcon },
  { name: "trash", label: "Recall", Component: TrashIcon },
];
