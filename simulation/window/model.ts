import type { DocumentUri } from "@irudd-text/core";

export class WindowModel {
  private readonly typedCharactersByBuffer = new Map<DocumentUri, Set<string>>();
  private readonly buffersWhereTypingMayBeReplaced = new Set<DocumentUri>();
  private activatedLast: DocumentUri | undefined;

  get bufferThatMustBeShown(): DocumentUri | undefined {
    return this.activatedLast;
  }

  get charactersThatMustSurvive(): ReadonlyMap<DocumentUri, ReadonlySet<string>> {
    return this.typedCharactersByBuffer;
  }

  recordBufferActivated(uri: DocumentUri): void {
    this.activatedLast = uri;
  }

  recordHumanTyped(uri: DocumentUri, character: string): void {
    if (this.buffersWhereTypingMayBeReplaced.has(uri)) {
      return;
    }
    const characters = this.typedCharactersByBuffer.get(uri) ?? new Set();
    characters.add(character);
    this.typedCharactersByBuffer.set(uri, characters);
  }

  recordFileReplacedFromOutside(uri: DocumentUri): void {
    this.typedCharactersByBuffer.delete(uri);
  }

  recordHistoryRequested(uri: DocumentUri): void {
    this.typedCharactersByBuffer.delete(uri);
  }

  recordReloadRequested(uri: DocumentUri): void {
    this.typedCharactersByBuffer.delete(uri);
    this.buffersWhereTypingMayBeReplaced.add(uri);
  }

  recordEverythingDelivered(): void {
    this.buffersWhereTypingMayBeReplaced.clear();
  }
}
