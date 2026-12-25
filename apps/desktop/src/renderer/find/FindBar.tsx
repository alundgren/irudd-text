import type { DocumentUri } from "@irudd-text/core";
import type { ReactNode } from "react";
import { useDesk } from "../app/desk-context.ts";
import { LazyFindBarContent } from "../app/lazy-views.ts";
import { useStore } from "../shared/store.ts";

export function FindBar({ uri }: { readonly uri: DocumentUri }): ReactNode {
  const { find } = useDesk();
  const isOpen = useStore(find.state, (state) => state.uri === uri);
  return isOpen ? <LazyFindBarContent.Component /> : null;
}
