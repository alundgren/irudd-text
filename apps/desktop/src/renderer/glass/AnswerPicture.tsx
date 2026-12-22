import type { ReactNode } from "react";

export function AnswerPicture({ svg }: { readonly svg: string | undefined }): ReactNode {
  return (
    svg && (
      <img
        src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
        alt="Picture that belongs to the answer"
      />
    )
  );
}
