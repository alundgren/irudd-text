import crypto from "node:crypto";
import type { DocumentUri, ViewportSnapshot } from "@irudd-text/core";
import { AuthorityError } from "../authority-error.ts";
import type { AuthorityEvent } from "../authority/authority-types.ts";
import {
  DEFAULT_PICTURE_MAX_WIDTH,
  type PlaceInFileList,
  type WindowAction,
  type WindowOutcome,
  type WindowPictureOptions,
  type WindowRequest,
} from "./window-actions.ts";

const LONGEST_ACTION_MS = 8_000;
const NO_ANSWER =
  "The window did not answer within 8 seconds. It may still finish; editor_state tells what it shows without asking the window.";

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

  async takePicture(options: WindowPictureOptions = {}): Promise<string> {
    const request: Extract<WindowRequest, { readonly kind: "take_picture" }> = {
      kind: "take_picture",
      ...(options.region === undefined ? {} : { region: options.region }),
      ...(options.uri === undefined ? {} : { uri: this.options.currentUriOf(options.uri) }),
      maxWidth: options.maxWidth ?? DEFAULT_PICTURE_MAX_WIDTH,
    };
    const { picturePath } = await this.ask(request);
    if (picturePath === undefined) {
      throw new AuthorityError({
        code: "window_refused",
        message: "The window could not be pictured.",
      });
    }
    return picturePath;
  }

  answered(requestId: string, outcome: WindowOutcome): void {
    const waiting = this.waiting.get(requestId);
    if (waiting) {
      this.waiting.delete(requestId);
      clearTimeout(waiting.timer);
      waiting.finish(outcome);
    }
  }

  private async ask(request: WindowRequest): Promise<WindowOutcome> {
    if (!this.isOpen) {
      throw new AuthorityError({ code: "invalid_target", message: "No window is open." });
    }
    const requestId = crypto.randomUUID();
    const outcome = await new Promise<WindowOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.answered(requestId, { problem: NO_ANSWER });
      }, LONGEST_ACTION_MS);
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
