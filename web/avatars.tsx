// The editor's two avatars (like deco.chat's): a person is round, everything else (an org, a site) is square, with the
// radius the kit's Avatar scales by size. Call sites pass no radius of their own.
import { Avatar, type AvatarProps } from "@decocms/ui/components/avatar.tsx";
import { SiteAvatar, type SiteAvatarProps } from "@decocms/ui/components/site-avatar.tsx";

type Size = AvatarProps["size"];

/** A person: round, their photo or initials. */
export function PersonAvatar({ name, image, size = "sm", muted, className }: { name: string; image?: string | null; size?: Size; muted?: boolean; className?: string }) {
  return <Avatar shape="circle" url={image ?? undefined} fallback={name} size={size} muted={muted} className={className} />;
}

/** An organization: square, its logo or initials. */
export function OrgAvatar({ name, logo, size = "sm", className }: { name: string; logo?: string | null; size?: Size; className?: string }) {
  return <Avatar shape="square" url={logo ?? undefined} fallback={name} size={size} className={className} />;
}

/**
 * A site (project): square, its favicon or initials. `org` adds the org's small square in the corner; pass it only
 * where the org is not already clear from the page (the home at "/"), not under /:org or /:org/:site.
 */
export function SiteMark({ icon, title, org, size = "sm", surface, className }: Omit<SiteAvatarProps, "size"> & { size?: SiteAvatarProps["size"] }) {
  return <SiteAvatar icon={icon} title={title} org={org ?? null} size={size} surface={surface} className={className} />;
}
