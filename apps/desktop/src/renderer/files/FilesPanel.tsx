import { Button } from "@ui-sdk/react/button";
import {
  Tree,
  TreeGroup,
  TreeItem,
  TreeItemIndicator,
  TreeItemLabel,
  treeFromPaths,
  type TreeItemData,
} from "@ui-sdk/react/tree";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useDesk, useDeskState, useStage, useStrip } from "../app/desk-context.ts";
import { Icon } from "../shared/Icon.tsx";
import { dragFromList } from "../strip/hand-gestures.ts";
import { FilesEdge, STARTING_FILES_WIDTH } from "./FilesEdge.tsx";
import { pathInFolder, uriInFolder } from "./file-names.ts";

function foldersAbove(path: string): readonly string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

interface MarkedFiles {
  readonly onStrip: ReadonlySet<string>;
  readonly activePath: string | undefined;
}

function useMarkedFiles(): MarkedFiles {
  const sheets = useStrip((strip) => strip.sheets);
  const activeUri = useStrip((strip) => strip.activeUri);
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  return useMemo(
    () => ({
      onStrip: new Set(sheets.map((sheet) => pathInFolder(sheet.uri, rootUri))),
      activePath: activeUri === undefined ? undefined : pathInFolder(activeUri, rootUri),
    }),
    [activeUri, rootUri, sheets],
  );
}

function Rows({
  items,
  marked,
  onKeep,
}: {
  readonly items: readonly TreeItemData[];
  readonly marked: MarkedFiles;
  readonly onKeep: (path: string) => void;
}): ReactNode {
  return items.map((item) => (
    <TreeItem key={item.value} value={item.value}>
      <TreeItemLabel
        data-path={item.value}
        data-on-strip={marked.onStrip.has(item.value) || undefined}
        data-active-file={marked.activePath === item.value || undefined}
        onDoubleClick={() => {
          if (!item.children) {
            onKeep(item.value);
          }
        }}
      >
        {item.children ? (
          <TreeItemIndicator>
            <Icon name="next" />
          </TreeItemIndicator>
        ) : (
          <span className="tree-dot" aria-hidden="true" />
        )}
        <span className="tree-name">{item.label}</span>
      </TreeItemLabel>
      {item.children && (
        <TreeGroup>
          <Rows items={item.children} marked={marked} onKeep={onKeep} />
        </TreeGroup>
      )}
    </TreeItem>
  ));
}

function FileTree({ files }: { readonly files: readonly string[] }): ReactNode {
  const desk = useDesk();
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  const marked = useMarkedFiles();
  const items = useMemo(() => treeFromPaths([...files]), [files]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const { activePath } = marked;

  useEffect(() => {
    if (activePath !== undefined && files.includes(activePath)) {
      setExpanded((before) => [...new Set([...before, ...foldersAbove(activePath)])]);
      const frame = requestAnimationFrame(() => {
        panel.current
          ?.querySelector(`[data-path="${CSS.escape(activePath)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
      return () => {
        cancelAnimationFrame(frame);
      };
    }
    return undefined;
  }, [activePath, files]);

  const startDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const row = (event.target as Element).closest<HTMLElement>("[data-path]");
    const path = row?.dataset["path"];
    if (event.button === 0 && rootUri !== undefined && path !== undefined && files.includes(path)) {
      dragFromList(desk, uriInFolder(rootUri, path), event.nativeEvent);
    }
  };

  return (
    <div ref={panel} className="tree-scroller" onPointerDown={startDrag}>
      <Tree
        aria-label="Files in this folder"
        items={items}
        expanded={expanded}
        onExpandedChange={(next) => setExpanded([...next])}
        onAction={(path) => {
          if (rootUri !== undefined && files.includes(path)) {
            void desk.openInFolder(path);
          }
        }}
      >
        <Rows
          items={items}
          marked={marked}
          onKeep={(path) => {
            if (rootUri !== undefined) {
              desk.keepSheet(uriInFolder(rootUri, path));
            }
          }}
        />
      </Tree>
    </div>
  );
}

export function FilesPanel(): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const files = useDeskState((state) => state.files);
  const width = useDeskState((state) => state.settings.filesWidth ?? STARTING_FILES_WIDTH);
  const panel = useRef<HTMLElement>(null);
  const takesFile = useStage(({ heldUri, isHeldNew }) => heldUri !== undefined && !isHeldNew);
  const isOverIt = useStage(({ dropping }) => dropping === "off");
  return (
    <aside ref={panel} className="files-panel" aria-label="Files" style={{ width }}>
      {folder ? (
        <FileTree files={files} />
      ) : (
        <div className="files-empty">
          <p>Open a folder to see its files here.</p>
          <Button className="key" onClick={() => void desk.openFolderDialog()}>
            Open folder
          </Button>
        </div>
      )}
      {takesFile && (
        <p className="take-off" data-hit={isOverIt || undefined}>
          Drop here to take it off the strip
        </p>
      )}
      <FilesEdge panel={panel} width={width} />
    </aside>
  );
}
