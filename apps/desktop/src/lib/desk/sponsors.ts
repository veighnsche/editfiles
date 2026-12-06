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

export const WALLPAPERS: Wallpaper[] = [
  { id: "01-morning-light", name: "Morning light" },
  { id: "02-glass-sky", name: "Glass sky" },
  { id: "03-soft-horizon", name: "Soft horizon" },
  { id: "04-blue-hour-clouds", name: "Blue hour" },
  { id: "05-dusk-cloud-sea", name: "Dusk cloud sea" },
];

export const DESK_WALLPAPER_ROOT = "/desk-assets/wallpapers";
