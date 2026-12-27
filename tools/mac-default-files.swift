import AppKit
import UniformTypeIdentifiers

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("\(message)\n".utf8))
  exit(1)
}

func fileTypes(of app: Bundle) -> [UTType] {
  let documentTypes = app.infoDictionary?["CFBundleDocumentTypes"] as? [[String: Any]] ?? []
  return documentTypes
    .flatMap { $0["LSItemContentTypes"] as? [String] ?? [] }
    .compactMap { UTType($0) }
}

func isDefault(_ app: Bundle, for type: UTType) -> Bool {
  NSWorkspace.shared.urlForApplication(toOpen: type)
    .flatMap { Bundle(url: $0) }?.bundleIdentifier == app.bundleIdentifier
}

func askToOpen(_ type: UTType, with app: Bundle) async throws {
  try await withCheckedThrowingContinuation { (answered: CheckedContinuation<Void, Error>) in
    NSWorkspace.shared.setDefaultApplication(at: app.bundleURL, toOpen: type) { error in
      if let error {
        answered.resume(throwing: error)
      } else {
        answered.resume()
      }
    }
  }
}

guard CommandLine.arguments.count == 2,
  let app = Bundle(url: URL(fileURLWithPath: CommandLine.arguments[1])),
  app.bundleIdentifier != nil
else {
  fail("Expected the path of an application.")
}

let typesToAskAbout = fileTypes(of: app).filter { !isDefault(app, for: $0) }
for type in typesToAskAbout {
  do {
    try await askToOpen(type, with: app)
  } catch CocoaError.userCancelled {
    continue
  } catch {
    fail("\(type.identifier): \(error)")
  }
}
print(typesToAskAbout.isEmpty ? "nothingLeft" : "asked")
