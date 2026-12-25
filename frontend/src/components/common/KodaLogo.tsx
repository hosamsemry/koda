interface KodaMarkProps {
  className?: string;
}

/** Modular Swiss K geometric brand mark. */
export function KodaMark({ className = "h-4 w-4" }: KodaMarkProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="5.5" y="5" width="6" height="22" rx="3" fill="var(--koda-mark-mid)" />
      <path
        d="M14.5 14.2C14.5 9.1 18.6 5 23.7 5H26V11.2C26 13.4 24.2 15.2 22 15.2H14.5V14.2Z"
        fill="var(--koda-mark-hi)"
      />
      <path
        d="M14.5 17.8H22C24.2 17.8 26 19.6 26 21.8V27H23.7C18.6 27 14.5 22.9 14.5 17.8Z"
        fill="var(--koda-mark-deep)"
      />
    </svg>
  );
}

interface KodaLogoProps {
  size?: "sm" | "md";
}

/** Tinted Tile Koda app emblem for TopBar and empty states. */
export function KodaLogo({ size = "md" }: KodaLogoProps) {
  const tileSize = size === "sm" ? "h-6 w-6 rounded-md" : "h-7 w-7 rounded-lg";
  const iconSize = size === "sm" ? "h-4 w-4" : "h-[18px] w-[18px]";
  return (
    <div
      className={`flex shrink-0 items-center justify-center bg-emerald-500/12 ring-1 ring-emerald-500/30 ${tileSize}`}
    >
      <KodaMark className={iconSize} />
    </div>
  );
}
