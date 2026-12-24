const COPYING_TEXT = "clipboard-sanitized-write";

export function isAllowedInWindow(
  permission: string,
  asked: { readonly requestingUrl: string; readonly isMainFrame: boolean },
  shellUrl: string,
): boolean {
  return permission === COPYING_TEXT && asked.isMainFrame && asked.requestingUrl === shellUrl;
}
