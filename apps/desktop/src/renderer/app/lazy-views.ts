import { lazyComponent } from "../shared/lazy-component.tsx";

export const LazyDrawer = lazyComponent(() =>
  import("../drawer/DeskDrawer.tsx").then((module) => module.Drawer),
);
export const LazyFinder = lazyComponent(() =>
  import("../find/Finder.tsx").then((module) => module.Finder),
);
export const LazyLinkQuestion = lazyComponent(() =>
  import("./LinkQuestion.tsx").then((module) => module.LinkQuestion),
);
export const LazyNameQuestion = lazyComponent(() =>
  import("../files/NameQuestion.tsx").then((module) => module.NameQuestion),
);
export const LazyFolderMenuPopup = lazyComponent(() =>
  import("./FolderMenuPopup.tsx").then((module) => module.FolderMenuPopup),
);
export const LazyMarkTools = lazyComponent(() =>
  import("./MarkTools.tsx").then((module) => module.MarkTools),
);
export const LazyComposer = lazyComponent(() =>
  import("../glass/Composer.tsx").then((module) => module.Composer),
);
export const LazyReply = lazyComponent(() =>
  import("../glass/Reply.tsx").then((module) => module.Reply),
);
export const LazyMarkLayer = lazyComponent(() =>
  import("../glass/MarkLayer.tsx").then((module) => module.MarkLayer),
);
export const LazyNotesOverlay = lazyComponent(() =>
  import("../glass/NotesOverlay.tsx").then((module) => module.NotesOverlay),
);
export const LazySceneNoteContent = lazyComponent(() =>
  import("../glass/NotesOverlay.tsx").then((module) => module.SceneNoteContent),
);
export const LazyPagePane = lazyComponent(() =>
  import("../preview/PagePane.tsx").then((module) => module.PagePane),
);
export const LazyFindBarContent = lazyComponent(() =>
  import("../find/FindBarContent.tsx").then((module) => module.FindBarContent),
);
export const LazySheetMenuPopup = lazyComponent(() =>
  import("../sheets/SheetMenuPopup.tsx").then((module) => module.SheetMenuPopup),
);
export const LazySheetViewChoice = lazyComponent(() =>
  import("../sheets/SheetViewChoice.tsx").then((module) => module.SheetViewChoice),
);
export const LazyFileMenuPopup = lazyComponent(() =>
  import("../files/FileMenuPopup.tsx").then((module) => module.FileMenuPopup),
);
export const LazyFileTree = lazyComponent(() =>
  import("../files/FileTree.tsx").then((module) => module.FileTree),
);
export const LazyStashTextPreview = lazyComponent(() =>
  import("../sheets/StashTextPreview.tsx").then((module) => module.StashTextPreview),
);
