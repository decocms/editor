// SHIM (deco Editor): stands in for Studio's module of the same path; see web/studio/README.md.
// Studio looks icons up in all of @untitledui/icons (`import *`, ~650 KB). The form only names matcher icons, so this
// map holds those; any other name is "not an icon", and the matcher falls back as in Studio (mapped name, then
// FilterLines).
import {
  Announcement01,
  Beaker02,
  Brackets,
  Calendar,
  Clock,
  Cloud01,
  CursorClick01,
  EyeOff,
  FilterLines,
  Flag01,
  Gift01,
  GitBranch01,
  Globe02,
  LayoutAlt01,
  Link03,
  MarkerPin01,
  Monitor01,
  Phone02,
  Shuffle01,
  Tablet01,
  User01,
  UserCheck01,
  Users03,
  UserX01,
} from "@untitledui/icons";
import type { ComponentType, SVGProps } from "react";

type IconComponent = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;

const ICON_MAP: Record<string, IconComponent> = {
  Announcement01,
  Beaker02,
  Brackets,
  Calendar,
  Clock,
  Cloud01,
  CursorClick01,
  EyeOff,
  FilterLines,
  Flag01,
  Gift01,
  GitBranch01,
  Globe02,
  LayoutAlt01,
  Link03,
  MarkerPin01,
  Monitor01,
  Phone02,
  Shuffle01,
  Tablet01,
  User01,
  UserCheck01,
  Users03,
  UserX01,
};

export function getIconComponent(name: string): IconComponent | undefined {
  return Object.hasOwn(ICON_MAP, name) ? ICON_MAP[name] : undefined;
}

export function getIconNames(): string[] {
  return Object.keys(ICON_MAP);
}
