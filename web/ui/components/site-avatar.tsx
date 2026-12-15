import { cn } from "../lib/utils.ts";
import { Avatar, type AvatarProps } from "./avatar.tsx";

type Size = "xs" | "sm" | "md" | "base";

/**
 * The org's badge by the site's size, as deco.chat draws an agent with its owner (web/features/chat/Message.svelte):
 * about half the tile, hanging ~15% past its bottom-right corner, with a ring of the surface's colour around it.
 */
const BADGE: Record<Size, { size: AvatarProps["size"]; className: string }> = {
  xs: { size: "3xs", className: "-right-1 -bottom-1 size-3 rounded-[3px] ring-[1.5px]" },
  sm: { size: "2xs", className: "-right-1 -bottom-1 size-4 rounded-sm ring-2" },
  md: { size: "2xs", className: "-right-1 -bottom-1 size-[18px] rounded-[5px] ring-2" },
  base: { size: "xs", className: "-right-1.5 -bottom-1.5 size-5 rounded-md ring-2" },
};

const SURFACE = {
  background: "ring-background",
  sidebar: "ring-sidebar",
  popover: "ring-popover",
  card: "ring-card",
} as const;

export interface SiteAvatarProps {
  /** The site's favicon. */
  icon?: string | null;
  /** The site's name: its initials while there is no icon. */
  title: string;
  /** The site's org: its logo as the small badge. None: the site alone. */
  org?: { name: string; logo?: string | null } | null;
  size?: Size;
  /** The colour behind the avatar, for the ring between the badge and the site. */
  surface?: keyof typeof SURFACE;
  /** For the site's tile (its radius, say). */
  className?: string;
}

/** A site's avatar with its org's logo small in the corner. An org alone keeps the plain `Avatar`. */
export function SiteAvatar({ icon, title, org, size = "base", surface = "background", className }: SiteAvatarProps) {
  const badge = BADGE[size];
  return (
    <span data-slot="site-avatar" className="relative inline-flex shrink-0">
      <Avatar url={icon ?? undefined} fallback={title} size={size} className={cn("shrink-0", className)} />
      {org && (
        <Avatar
          data-slot="site-avatar-org"
          aria-hidden="true"
          title={org.name}
          url={org.logo ?? undefined}
          fallback={org.name}
          size={badge.size}
          className={cn("absolute", badge.className, SURFACE[surface])}
        />
      )}
    </span>
  );
}
