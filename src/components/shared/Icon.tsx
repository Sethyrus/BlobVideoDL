import type { SVGProps } from "react";

/** Inline 16×16 stroke icons — one place to add or restyle them, no icon library needed. */
const PATHS = {
  search: "M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.8 10.8 14 14",
  folder: "M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z",
  settings: "M2 4h3.2M8.8 4H14M2 8h7.2M12.8 8H14M2 12h2.2M7.8 12H14M7 4a1.8 1.8 0 1 0-3.6 0A1.8 1.8 0 0 0 7 4zM12.8 8A1.8 1.8 0 1 0 9.2 8a1.8 1.8 0 0 0 3.6 0zM7.8 12a1.8 1.8 0 1 0-3.6 0 1.8 1.8 0 0 0 3.6 0z",
  close: "m4 4 8 8M12 4l-8 8",
  open: "M9 3h4v4M13 3 7.5 8.5M12 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h2.5",
  check: "m3 8.5 3.5 3.5L13 4.5",
  alert: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 5v3.5M8 11h.01",
  info: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.5V11M8 5h.01",
  download: "M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 13h10",
  retry: "M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
