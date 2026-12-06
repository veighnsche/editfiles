export interface Sponsor {
  name: string;
  url: string;
  note: string;
}

export const SPONSORS: Sponsor[] = [
  { name: "Manolea", url: "https://manolea.nl", note: "AI makers" },
  { name: "LevitateOS", url: "https://levitateos.org", note: "Linux system" },
  { name: "AcornOS", url: "https://levitateos.org/acorn", note: "Linux system" },
  { name: "statsfor.app", url: "https://statsfor.app", note: "Analytics" },
  { name: "shippibility", url: "https://shippibility.com", note: "Launch directory" },
  { name: "rbee stream", url: "https://rbee.stream", note: "AI cloud" },
  { name: "Restobesto", url: "https://restobesto.biz", note: "Restaurant posts" },
  { name: "Factory", url: "https://sodaos.dev/factory", note: "Agent workspace" },
];

export interface Wallpaper {
  id: string;
  name: string;
}

// Each wallpaper has a light and a dark file; the desk shows the one matching the theme.
export const WALLPAPERS: Wallpaper[] = [
  { id: "01-still-lake", name: "Still lake" },
  { id: "02-fresh-leaves", name: "Fresh leaves" },
  { id: "03-warm-haze", name: "Warm haze" },
  { id: "04-frosted-glass", name: "Frosted glass" },
  { id: "05-lavender-dawn", name: "Lavender dawn" },
  { id: "06-sunlit-shallows", name: "Sunlit shallows" },
];

export const DEFAULT_WALLPAPER = "01-still-lake";
export const DESK_WALLPAPER_ROOT = "/desk-assets/wallpapers";

export function wallpaperFile(id: string, theme: "light" | "dark", thumb = false): string {
  return thumb ? `${DESK_WALLPAPER_ROOT}/thumbs/${id}-${theme}.jpg` : `${DESK_WALLPAPER_ROOT}/${id}-${theme}.png`;
}
