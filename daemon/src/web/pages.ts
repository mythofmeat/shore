export const UI_PATH = "/v4";

const within = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

export function pageAsset(path: string): string {
  if (within(path, "/workspace")) return "/";
  return within(path, UI_PATH) ? UI_PATH : path;
}
