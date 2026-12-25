import type { DocumentUri } from "@irudd-text/core";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDesk, useDeskState, useText } from "../app/desk-context.ts";
import { fileNameOf, previewKindOf } from "../shared/file-names.ts";
import { MarkLayer } from "../glass/MarkLayer.tsx";
import { WalkPage } from "../walk/WalkPage.tsx";
import { FramePage } from "./FramePage.tsx";
import { MarkdownPage } from "./MarkdownPage.tsx";
import { usePageLinks, useScrolledPane } from "./use-scrolled-pane.ts";
import { usePreviewUrl } from "./use-preview-url.ts";

function MarkdownPane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const { scroller, content, width, place } = useScrolledPane(uri);
  const text = useDeferredValue(useText(uri));
  const markdown = useMemo(() => text?.toString() ?? "", [text]);
  const links = usePageLinks(uri, scroller);
  const [, setLayouts] = useState(0);

  useEffect(() => {
    setLayouts((count) => count + 1);
  }, [markdown]);

  return (
    <div ref={scroller} className="page-pane" data-pane="page" data-scrolls tabIndex={0}>
      <div ref={content} className="page-content">
        <MarkdownPage markdown={markdown} links={links} />
        <MarkLayer uri={uri} space="page" width={width} place={place} />
      </div>
    </div>
  );
}

function PicturePane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const url = usePreviewUrl(uri);
  const picture = useRef<HTMLImageElement>(null);
  const { scroller, content, width, place } = useScrolledPane(uri, picture);
  const { stage } = useDesk();
  return (
    <div
      ref={scroller}
      className="page-pane picture-pane"
      data-pane="page"
      data-scrolls
      data-grab
      tabIndex={0}
    >
      <div ref={content} className="page-content">
        {url && (
          <img
            ref={picture}
            className="picture"
            src={url}
            alt={fileNameOf(uri)}
            draggable={false}
            onLoad={() => stage.wake()}
          />
        )}
        <MarkLayer uri={uri} space="page" width={width} place={place} />
      </div>
    </div>
  );
}

export function PagePane({ uri }: { readonly uri: DocumentUri }): ReactNode {
  useDeskState((state) => state.settings.textSize);
  switch (previewKindOf(uri)) {
    case "markdown":
      return <MarkdownPane uri={uri} />;
    case "picture":
      return <PicturePane uri={uri} />;
    case "page":
      return <FramePage uri={uri} />;
    case "walk":
      return <WalkPage uri={uri} />;
    case undefined:
      return null;
  }
}
