import type { FinderPage, FolderSearchResult } from "@irudd-text/authority";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDesk, useDeskState, useArrangement } from "../app/desk-context.ts";
import { useFocusAfterDialog } from "../app/focus-after-dialog.ts";
import { pathInFolder } from "../shared/file-names.ts";
import { Icon } from "../shared/Icon.tsx";
import {
  findPreparedByName,
  preparePaths,
  type NameFound,
  type PreparedPath,
} from "./find-by-name.ts";

const MOST_NAMES_SHOWN = 60;
const MOST_LINES_SHOWN = 300;
const SEARCH_AFTER_MS = 30;
const NOTHING_FOUND: FolderSearchResult = { matches: [], truncated: false };
const cachedPreparedFolderPaths = new WeakMap<readonly string[], readonly PreparedPath[]>();

function getPreparedFolderPaths(paths: readonly string[]): readonly PreparedPath[] {
  let prepared = cachedPreparedFolderPaths.get(paths);
  if (!prepared) {
    prepared = preparePaths(paths);
    cachedPreparedFolderPaths.set(paths, prepared);
  }
  return prepared;
}

function drawMarkedSlice(
  path: string,
  from: number,
  to: number,
  letters: readonly number[],
): ReactNode {
  if (from >= to) {
    return null;
  }
  if (letters.length === 0) {
    return path.slice(from, to);
  }
  const parts: ReactNode[] = [];
  let cursor = from;
  let index = 0;
  while (index < letters.length && letters[index]! < from) {
    index++;
  }
  while (index < letters.length && letters[index]! < to) {
    const runStart = letters[index]!;
    if (runStart > cursor) {
      parts.push(path.slice(cursor, runStart));
    }
    let runEnd = runStart + 1;
    index++;
    while (index < letters.length && letters[index]! === runEnd && runEnd < to) {
      runEnd++;
      index++;
    }
    parts.push(<mark key={runStart}>{path.slice(runStart, runEnd)}</mark>);
    cursor = runEnd;
  }
  if (parts.length === 0) {
    return path.slice(from, to);
  }
  if (cursor < to) {
    parts.push(path.slice(cursor, to));
  }
  return parts;
}

function NameWithLetters({ path, letters }: NameFound): ReactNode {
  const nameStart = path.lastIndexOf("/") + 1;
  return (
    <>
      <span className="found-name">{drawMarkedSlice(path, nameStart, path.length, letters)}</span>
      <span className="found-folder">
        {drawMarkedSlice(path, 0, Math.max(0, nameStart - 1), letters)}
      </span>
    </>
  );
}

function FileNames({ onDone }: { readonly onDone: () => void }): ReactNode {
  const desk = useDesk();
  const folderFiles = useDeskState((state) => state.folderFiles);
  const hasFolder = useDeskState((state) => state.folder !== undefined);
  const rootUri = useDeskState((state) => state.folder?.rootUri);
  const sheets = useArrangement(({ sheets }) => sheets);
  const [wanted, setWanted] = useState("");
  const uriByPath = useMemo(
    () => new Map(sheets.map((sheet) => [pathInFolder(sheet.uri, rootUri), sheet.uri])),
    [rootUri, sheets],
  );
  const preparedPaths = useMemo(() => {
    const folderList = folderFiles?.paths;
    if (!folderList || folderList.length === 0) {
      return preparePaths([...uriByPath.keys()]);
    }
    const preparedFolder = getPreparedFolderPaths(folderList);
    if (uriByPath.size === 0) {
      return preparedFolder;
    }
    return [
      ...preparePaths([...uriByPath.keys()]),
      ...preparedFolder.filter((entry) => !uriByPath.has(entry.path)),
    ];
  }, [folderFiles, uriByPath]);
  const found = useMemo(
    () => findPreparedByName(preparedPaths, wanted, MOST_NAMES_SHOWN),
    [preparedPaths, wanted],
  );
  useEffect(() => {
    void desk.attempt(() => desk.listFolderFiles());
  }, [desk]);
  const emptyText = (): string => {
    if (!hasFolder) {
      return "Open a folder to find its files.";
    }
    return folderFiles ? "No file with that name." : "Looking through the folder";
  };
  return (
    <Command
      filter={false}
      query={wanted}
      onQueryChange={(next, { reason }) => {
        if (reason === "escape-key") {
          onDone();
        } else {
          setWanted(next);
        }
      }}
      onAction={(path) => {
        const uri = uriByPath.get(path);
        onDone();
        void (uri === undefined ? desk.openInFolder(path) : desk.openUri(uri));
      }}
    >
      <label className="well">
        <Icon name="search" />
        <CommandInput autoFocus aria-label="File name" placeholder="Go to a file" />
      </label>
      <CommandEmpty className="found-empty">{emptyText()}</CommandEmpty>
      <CommandList className="found-list">
        {found.map((name) => (
          <CommandItem key={name.path} value={name.path} label={name.path} className="found">
            <NameWithLetters {...name} />
          </CommandItem>
        ))}
      </CommandList>
      {folderFiles?.truncated && (
        <p className="found-more">
          This folder has more files than fit here. Files deep inside it may be missing.
        </p>
      )}
    </Command>
  );
}

function useFolderSearch(wanted: string): FolderSearchResult & { readonly isSearching: boolean } {
  const { bridge } = useDesk();
  const rootPath = useDeskState((state) => state.folder?.rootPath);
  const [answer, setAnswer] = useState({ query: "", result: NOTHING_FOUND });
  const previousQuery = useRef("");
  const query = wanted.trim().length === 0 ? "" : wanted;

  useLayoutEffect(() => {
    const previous = previousQuery.current;
    previousQuery.current = query;
    if (rootPath === undefined || query.length === 0) {
      return undefined;
    }
    let isCurrent = true;
    const runSearch = (): void => {
      bridge
        .searchFolder({ path: rootPath, query, limit: MOST_LINES_SHOWN })
        .catch(() => NOTHING_FOUND)
        .then(
          (result) => {
            if (isCurrent) {
              setAnswer({ query, result });
            }
          },
          () => undefined,
        );
    };
    const isInitialMultiChar = previous.length === 0 && query.length >= 2;
    if (isInitialMultiChar) {
      runSearch();
      return () => {
        isCurrent = false;
      };
    }
    const timer = setTimeout(runSearch, SEARCH_AFTER_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [bridge, query, rootPath]);

  const result = query.length === 0 ? NOTHING_FOUND : answer.result;
  return { ...result, isSearching: query !== answer.query && query.length > 0 };
}

function TextInFolder({ onDone }: { readonly onDone: () => void }): ReactNode {
  const desk = useDesk();
  const folder = useDeskState((state) => state.folder);
  const [wanted, setWanted] = useState(() => desk.selectedLine());
  const { matches, truncated, isSearching } = useFolderSearch(wanted);
  const files = useMemo(() => {
    const byUri = Map.groupBy(
      matches.map((match, index) => ({ ...match, index })),
      (match) => match.uri,
    );
    return [...byUri];
  }, [matches]);
  const emptyText = (): string => {
    if (!folder) {
      return "Open a folder to search in it.";
    }
    return wanted.trim().length === 0 ? "" : isSearching ? "Searching" : "Not found.";
  };
  return (
    <Command
      filter={false}
      query={wanted}
      onQueryChange={(next, { reason }) => {
        if (reason === "escape-key") {
          onDone();
        } else {
          setWanted(next);
        }
      }}
      onAction={(index) => {
        const match = matches[Number(index)];
        onDone();
        if (match) {
          void desk.openUri(match.uri, { line: match.line, column: match.column });
        }
      }}
    >
      <label className="well">
        <Icon name="search" />
        <CommandInput
          autoFocus
          aria-label="Text to find"
          placeholder="Find in all files"
          onFocus={(event) => event.currentTarget.select()}
        />
      </label>
      <CommandEmpty className="found-empty">{emptyText()}</CommandEmpty>
      <CommandList className="found-list">
        {files.map(([uri, lines]) => (
          <CommandGroup key={uri}>
            <CommandGroupLabel className="found-file">
              {pathInFolder(uri, folder?.rootUri)}
            </CommandGroupLabel>
            {lines.map((line) => (
              <CommandItem
                key={line.index}
                value={String(line.index)}
                label={line.text}
                className="found found-line"
              >
                <span className="found-number">{line.line}</span>
                <span className="found-text">{line.text.trim()}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
      {truncated && <p className="found-more">There are more. Write a longer text to narrow it.</p>}
    </Command>
  );
}

const TITLES: Readonly<Record<FinderPage, string>> = {
  files: "Go to a file",
  text: "Find in all files",
};

export function Finder(): ReactNode {
  const desk = useDesk();
  const page = useDeskState((state) => state.finderPage);
  const focusAfter = useFocusAfterDialog(page !== undefined);
  const close = (): void => desk.state.patch({ finderPage: undefined });
  return (
    <Dialog
      open={page !== undefined}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="finder" finalFocus={focusAfter}>
        <DialogTitle className="unseen">{TITLES[page ?? "files"]}</DialogTitle>
        {page === "text" ? (
          <TextInFolder onDone={close} />
        ) : page === "files" ? (
          <FileNames onDone={close} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
