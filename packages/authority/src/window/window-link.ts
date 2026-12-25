import crypto from "node:crypto";
import type { DocumentUri, ViewportSnapshot } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import { filePathToDocumentUri, normalizeTargetToFilePath } from "../fs/uri.ts";
import type { AuthorityEvent } from "../authority/authority-types.ts";
import type {
  LooksAtWalk,
  PlaceInFileList,
  WalkToLookAt,
  WindowAction,
  WindowOutcome,
  WindowRequest,
} from "./window-actions.ts";

const LONGEST_ACTION_MS = 8_000;
export const LONGEST_LOOK_AT_WALK_MS = 45_000;
const NO_ANSWER =
  "The window did not answer in time. It may still finish; editor_state tells what it shows without asking the window.";

interface Waiting {
  readonly finish: (outcome: WindowOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface WindowLinkOptions {
  readonly emit: (event: AuthorityEvent) => void;
  readonly currentUriOf: (uri: DocumentUri) => DocumentUri;
}

export class WindowLink {
  viewport: ViewportSnapshot | undefined;
  private readonly options: WindowLinkOptions;
  private readonly waiting = new Map<string, Waiting>();
  private isOpen = false;

  constructor(options: WindowLinkOptions) {
    this.options = options;
  }

  get isAttached(): boolean {
    return this.isOpen;
  }

  attach(): void {
    this.isOpen = true;
  }

  detach(): void {
    this.isOpen = false;
    this.viewport = undefined;
    for (const requestId of this.waiting.keys()) {
      this.answered(requestId, { problem: "The window was closed." });
    }
  }

  async showInFileList(place: PlaceInFileList): Promise<void> {
    await this.ask({ kind: "show_in_file_list", place });
  }

  async act(action: WindowAction): Promise<void> {
    await this.ask(this.withCurrentUris(action));
  }

  async takePicture(): Promise<string> {
    const { picturePath } = await this.ask({ kind: "take_picture" });
    if (picturePath === undefined) {
      throw new AuthorityError({
        code: "window_refused",
        message: "The window could not be pictured.",
      });
    }
    return picturePath;
  }

  async lookAtWalk(pathOrUri: string, steps: readonly string[] | undefined): Promise<LooksAtWalk> {
    const filePath = normalizeTargetToFilePath(pathOrUri);
    if (filePath === undefined) {
      throw new AuthorityError({
        code: "invalid_target",
        message: "Only a walk that is saved on disk can be looked at.",
      });
    }
    const walk: WalkToLookAt = { uri: filePathToDocumentUri(filePath), steps };
    const { looksAtWalk } = await this.ask({ kind: "look_at_walk", walk }, LONGEST_LOOK_AT_WALK_MS);
    if (looksAtWalk === undefined) {
      throw new AuthorityError({
        code: "window_refused",
        message: "The walk could not be pictured.",
      });
    }
    return looksAtWalk;
  }

  answered(requestId: string, outcome: WindowOutcome): void {
    const waiting = this.waiting.get(requestId);
    if (waiting) {
      this.waiting.delete(requestId);
      clearTimeout(waiting.timer);
      waiting.finish(outcome);
    }
  }

  private async ask(request: WindowRequest, longestMs = LONGEST_ACTION_MS): Promise<WindowOutcome> {
    if (!this.isOpen) {
      throw new AuthorityError({ code: "invalid_target", message: "No window is open." });
    }
    const requestId = crypto.randomUUID();
    const outcome = await new Promise<WindowOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.answered(requestId, { problem: NO_ANSWER });
      }, longestMs);
      this.waiting.set(requestId, { finish: resolve, timer });
      this.options.emit({ kind: "window_requested", requestId, request });
    });
    if (outcome.problem !== undefined) {
      throw new AuthorityError({ code: "window_refused", message: outcome.problem });
    }
    return outcome;
  }

  private withCurrentUris(action: WindowAction): WindowAction {
    const { currentUriOf } = this.options;
    if (action.kind === "move_in_stash") {
      return {
        ...action,
        uri: currentUriOf(action.uri),
        after: action.after && currentUriOf(action.after),
      };
    }
    if (!("uri" in action) || action.uri === null) {
      return action;
    }
    return { ...action, uri: currentUriOf(action.uri) };
  }
}
