import type { DocumentUri } from "@irudd-text/core";

const WEB_ADDRESS = /^(?:https?|mailto):/i;
const OTHER_SCHEME_OR_HOST = /^(?:[a-z][\w+.-]*:|[\\/]{2})/i;

export interface LinkTarget {
  readonly heading?: string;
  readonly address?: string;
  readonly fileUri?: DocumentUri;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function isLinkToFile(href: string): boolean {
  return !OTHER_SCHEME_OR_HOST.test(href);
}

export function whereLinkGoes(href: string, fromUri: DocumentUri): LinkTarget | undefined {
  if (href.startsWith("#")) {
    return { heading: decoded(href.slice(1)) };
  }
  if (WEB_ADDRESS.test(href)) {
    return { address: href };
  }
  if (!isLinkToFile(href) || !fromUri.startsWith("file:")) {
    return undefined;
  }
  const target = new URL(href.replace(/[?#].*$/, ""), fromUri);
  return target.host === new URL(fromUri).host
    ? { fileUri: target.href as DocumentUri }
    : undefined;
}
