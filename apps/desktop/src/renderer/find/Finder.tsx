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
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDesk, useDeskState, useArrangement } from "../app/desk-context.ts";
import { useFocusAfterDialog } from "../app/focus-after-dialog.ts";
import { pathInFolder } from "../shared/file-names.ts";
import { findPreparedByName, preparePaths, type NameFound } from "./find-by-name.ts";

const MOST_NAMES_SHOWN = 60;
const MOST_LINES_SHOWN = 300;
const SEARCH_AFTER_MS = 15;
const NOTHING_FOUND: FolderSearchResult = { matches: [], truncated: false };

function NameWithLetters({ path, letters }: NameFound): ReactNode {
  const nameStart = path.lastIndexOf("/") + 1;
  const marked = new Set(letters);
  const draw = (from: number, to: number): ReactNode =>
    Array.from(path.slice(from, to), (letter, index) =>
      marked.has(from + index) ? <mark key={index}>{letter}</mark> : letter,
    );
  return (
    <>
      <span className="found-name">{draw(nameStart, path.length)}</span>
      <span className="found-folder">{draw(0, Math.max(0, nameStart - 1))}</span>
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
  const preparedPaths = useMemo(
    () => preparePaths([...new Set([...uriByPath.keys(), ...(folderFiles?.paths ?? [])])]),
    [folderFiles, uriByPath],
  );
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
      <CommandInput autoFocus aria-label="File name" placeholder="Go to a file" />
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

  useEffect(() => {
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
      <CommandInput
        autoFocus
        aria-label="Text to find"
        placeholder="Find in all files"
        onFocus={(event) => event.currentTarget.select()}
      />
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
        {page === "text" ? <TextInFolder onDone={close} /> : <FileNames onDone={close} />}
      </DialogContent>
    </Dialog>
  );
}
