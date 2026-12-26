import type { DocumentUri } from "@irudd-text/core";
import { useEffect, useState } from "react";
import { useDesk } from "../app/desk-context.ts";

const LIVE_FILES = /\.(?:html?|css|m?js|svg|json)$/i;
const RELOAD_AFTER_MS = 350;

export interface PreviewUrlState {
  readonly url: string | undefined;
  readonly isResolving: boolean;
}

export function usePreviewUrlState(uri: DocumentUri, enabled = true): PreviewUrlState {
  const { bridge, lastTextChange } = useDesk();
  const [resolved, setResolved] = useState<{
    readonly uri: DocumentUri;
    readonly url: string | undefined;
  }>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let isWanted = true;
    void bridge.getPreviewUrl({ uri }).then(
      (found) => {
        if (isWanted) {
          setResolved({ uri, url: found ?? undefined });
        }
      },
      () => {
        if (isWanted) {
          setResolved({ uri, url: undefined });
        }
      },
    );
    return () => {
      isWanted = false;
    };
  }, [bridge, enabled, uri]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = lastTextChange.subscribe(() => {
      if (LIVE_FILES.test(lastTextChange.get().uri ?? "")) {
        clearTimeout(timer);
        timer = setTimeout(() => setVersion((current) => current + 1), RELOAD_AFTER_MS);
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled, lastTextChange]);

  if (!enabled) {
    return { url: undefined, isResolving: false };
  }
  const isResolving = resolved?.uri !== uri;
  const baseUrl = isResolving ? undefined : resolved.url;
  return {
    url: baseUrl && `${baseUrl}?v=${version}`,
    isResolving,
  };
}

export function usePreviewUrl(uri: DocumentUri, enabled = true): string | undefined {
  return usePreviewUrlState(uri, enabled).url;
}
