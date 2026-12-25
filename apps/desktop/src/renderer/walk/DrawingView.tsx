import { useMemo, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../shared/Icon.tsx";
import { lastNameIn } from "../shared/file-names.ts";
import { layOut, type PlacedBox, type PlacedLink } from "./layout.ts";
import type { Drawing } from "./walk.ts";

const LARGEST_SCALE = 1.3;

export interface DrawingRoom {
  readonly width: number;
  readonly height: number;
  readonly mostMessages: number;
}

function byId(one: { readonly id: string }, other: { readonly id: string }): number {
  return one.id < other.id ? -1 : 1;
}

function BoxView({
  box,
  pictureUrl,
  onOpenWalk,
}: {
  readonly box: PlacedBox;
  readonly pictureUrl: (source: string) => string | undefined;
  readonly onOpenWalk: (file: string) => void;
}): ReactNode {
  const { walk, letter } = box;
  const style: CSSProperties = {
    transform: `translate(${box.left}px, ${box.top}px)`,
    width: box.width,
    height: box.height,
    ...(letter === undefined ? {} : { fontSize: letter * 1.6 }),
  };
  const inside = (
    <>
      {box.picture !== undefined && (
        <img src={pictureUrl(box.picture)} alt={box.text ?? ""} draggable={false} />
      )}
      {box.text !== undefined && <b>{box.text}</b>}
      {box.sub !== undefined && <small>{box.sub}</small>}
    </>
  );
  const looks = { "data-look": box.look, "data-tone": box.tone, "data-name": box.text ?? box.id };
  return walk === undefined ? (
    <div className="walk-box" {...looks} style={style}>
      {inside}
    </div>
  ) : (
    <button
      type="button"
      className="walk-box"
      {...looks}
      style={style}
      title={`Open ${lastNameIn(walk)}`}
      onClick={() => onOpenWalk(walk)}
    >
      {inside}
      <Icon name="next" />
    </button>
  );
}

function LinkView({ link }: { readonly link: PlacedLink }): ReactNode {
  return (
    <path
      data-tone={link.tone}
      data-dashed={link.isDashed || undefined}
      style={{ d: `path("${link.path}")` } as CSSProperties}
    />
  );
}

export function DrawingView({
  drawing,
  room,
  pictureUrl,
  onOpenWalk,
}: {
  readonly drawing: Drawing;
  readonly room: DrawingRoom;
  readonly pictureUrl: (source: string) => string | undefined;
  readonly onOpenWalk: (file: string) => void;
}): ReactNode {
  const { width, height, boxes, links } = useMemo(() => {
    const laidOut = layOut(drawing, room.mostMessages);
    return {
      ...laidOut,
      boxes: [...laidOut.boxes].sort(byId),
      links: [...laidOut.links].sort(byId),
    };
  }, [drawing, room.mostMessages]);
  const scale = Math.min(LARGEST_SCALE, room.width / width, room.height / height);
  return (
    <figure className="walk-drawing" style={{ height: height * scale }}>
      {drawing.title !== undefined && <figcaption>{drawing.title}</figcaption>}
      <div className="walk-drawing-page" style={{ width, height, scale }}>
        {boxes.map((box) => (
          <BoxView key={box.id} box={box} pictureUrl={pictureUrl} onOpenWalk={onOpenWalk} />
        ))}
        <svg aria-hidden="true">
          {links.map((link) => (
            <LinkView key={link.id} link={link} />
          ))}
        </svg>
        {links.map(
          ({ id, text, middle, tone }) =>
            text !== undefined && (
              <span
                key={id}
                className="walk-link-text"
                data-tone={tone}
                style={{ transform: `translate(${middle.x}px, ${middle.y}px)` }}
              >
                <i>{text}</i>
              </span>
            ),
        )}
      </div>
    </figure>
  );
}
