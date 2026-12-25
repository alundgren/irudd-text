import type { DocumentUri } from "@irudd-text/core";
import { useEffect, useState } from "react";
import { useDesk } from "../app/desk-context.ts";

const LIVE_FILES = /\.(?:html?|css|m?js|svg|json)$/i;
const RELOAD_AFTER_MS = 350;

export function usePreviewUrl(uri: DocumentUri, enabled = true): string | undefined {
  const { bridge, lastTextChange } = useDesk();
  const [url, setUrl] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let isWanted = true;
    void bridge.getPreviewUrl({ uri }).then((found) => {
      if (isWanted) {
        setUrl(found ?? undefined);
      }
    });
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

  return enabled && url ? `${url}?v=${version}` : undefined;
}
