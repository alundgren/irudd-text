const MARKDOWN_TYPE = "net.daringfireball.markdown";
const MAC_FILE_TYPES = [
  { name: "Markdown document", type: MARKDOWN_TYPE },
  { name: "Text document", type: "public.plain-text" },
  { name: "HTML document", type: "public.html" },
];
export const MAC_INFO = {
  CFBundleIconFile: "icon.icns",
  CFBundleDocumentTypes: MAC_FILE_TYPES.map(({ name, type }) => ({
    CFBundleTypeName: name,
    CFBundleTypeRole: "Editor",
    LSHandlerRank: "Alternate",
    LSItemContentTypes: [type],
  })),
  UTImportedTypeDeclarations: [
    {
      UTTypeIdentifier: MARKDOWN_TYPE,
      UTTypeDescription: "Markdown document",
      UTTypeConformsTo: ["public.plain-text"],
      UTTypeTagSpecification: { "public.filename-extension": ["md", "markdown"] },
    },
  ],
};
