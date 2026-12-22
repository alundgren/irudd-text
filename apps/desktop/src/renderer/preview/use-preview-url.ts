import type { DocumentUri } from "@irudd-text/core";
import { useEffect, useState } from "react";
import { useDesk } from "../app/desk-context.ts";

const LIVE_FILES = /\.(?:html?|css|m?js|svg|json)$/i;
const RELOAD_AFTER_MS = 350;

export function usePreviewUrl(uri: DocumentUri): string | undefined {
  const { bridge, lastTextChange } = useDesk();
  const [url, setUrl] = useState<string>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let isWanted = true;
    void bridge.getPreviewUrl({ uri }).then((found) => {
      if (isWanted) {
        setUrl(found ?? undefined);
      }
    });
    return () => {
      isWanted = false;
    };
  }, [bridge, uri]);

  useEffect(() => {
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
  }, [lastTextChange]);

  return url && `${url}?v=${version}`;
}
