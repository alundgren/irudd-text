import { memo, type ReactNode } from "react";
import type { Inline } from "./markdown/inline.ts";

export interface PageLinks {
  readonly pictureUrl: (source: string) => string | undefined;
  readonly follow: (href: string) => void;
}

export const InlineContent = memo(function InlineContent({
  content,
  links,
}: {
  readonly content: readonly Inline[];
  readonly links: PageLinks;
}): ReactNode {
  return content.map((inline, index) => {
    const key = `${inline.kind}-${index}`;
    switch (inline.kind) {
      case "text":
        return inline.text;
      case "code":
        return <code key={key}>{inline.text}</code>;
      case "break":
        return <br key={key} />;
      case "image":
        return (
          <img
            key={key}
            src={links.pictureUrl(inline.source)}
            alt={inline.description}
            draggable={false}
          />
        );
      case "link":
        return (
          <a
            key={key}
            href={inline.href}
            title={inline.href}
            onClick={(event) => {
              event.preventDefault();
              links.follow(inline.href);
            }}
          >
            <InlineContent content={inline.children} links={links} />
          </a>
        );
      case "strong":
        return (
          <strong key={key}>
            <InlineContent content={inline.children} links={links} />
          </strong>
        );
      case "emphasis":
        return (
          <em key={key}>
            <InlineContent content={inline.children} links={links} />
          </em>
        );
      case "struck":
        return (
          <s key={key}>
            <InlineContent content={inline.children} links={links} />
          </s>
        );
    }
  });
});
