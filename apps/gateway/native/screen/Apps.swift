import AppKit

/// 这台 Mac 上的应用：正在运行的、装着的，以及它们的名称和图标（ADESK-US-220、ADESK-US-227）。
enum Apps {
  /// 列应用要读几百个文件，取图标要画图，都不占主线程：鼠标和键盘在主线程上转发。
  static let queue = DispatchQueue(label: "io.aiao.mica.screen.apps", qos: .userInitiated)

  /// 正在运行、在 Dock 里出现的应用；不含没有标识的程序。
  static func running() -> [[String: Any]] {
    var names: [String: String] = [:]
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
      if let id = app.bundleIdentifier { names[id] = names[id] ?? app.localizedName ?? id }
    }
    return sorted(names)
  }

  /// 装在常规位置、有自己窗口的应用；子文件夹只看一层，例如「实用工具」。
  static func installed() -> [[String: Any]] {
    let files = FileManager.default
    let roots = ["/Applications", "/System/Applications", files.homeDirectoryForCurrentUser.path + "/Applications"]
    let list = { (folder: URL) in
      (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
    }
    var names: [String: String] = [:]
    for entry in roots.flatMap({ list(URL(fileURLWithPath: $0)) }) {
      for url in entry.pathExtension == "app" ? [entry] : list(entry) {
        guard let (id, info) = identity(url), !flag(info["LSUIElement"]), !flag(info["LSBackgroundOnly"]) else { continue }
        names[id] = names[id] ?? name(of: url)
      }
    }
    return sorted(names)
  }

  /// 按标识找应用；没有装、也没有在运行的不返回。
  static func describe(ids: [String]) -> [[String: Any]] {
    ids.compactMap { id in
      if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return ["id": id, "name": name(of: url)] }
      return process(id).map { ["id": id, "name": $0.localizedName ?? id] }
    }
  }

  /// 从访达拖进来或选中的文件；不是应用的不返回。
  static func describe(paths: [String]) -> [[String: Any]] {
    paths.compactMap { path in
      let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
      return identity(url).map { ["id": $0.id, "name": name(of: url)] }
    }
  }

  static func icons(_ ids: [String], size: Int) -> [String: String] {
    var icons: [String: String] = [:]
    for id in ids {
      let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)
      guard let image = url.map({ NSWorkspace.shared.icon(forFile: $0.path) }) ?? process(id)?.icon,
        let bitmap = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let context = NSGraphicsContext(bitmapImageRep: bitmap)
      else { continue }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = context
      image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
      NSGraphicsContext.restoreGraphicsState()
      if let data = bitmap.representation(using: .png, properties: [:]), data.count <= size * size * 4 {
        icons[id] = data.base64EncodedString()
      }
    }
    return icons
  }

  /// 和点一下程序坞图标一样：没有运行就启动，运行着但没有窗口就请它打开一个。不把它放到最前面。
  static func open(_ id: String, done: @escaping (Bool) -> Void) {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return done(false) }
    let options = NSWorkspace.OpenConfiguration()
    options.activates = false
    options.addsToRecentItems = false
    NSWorkspace.shared.openApplication(at: url, configuration: options) { app, _ in done(app != nil) }
  }

  private static func process(_ id: String) -> NSRunningApplication? {
    NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier == id }
  }

  private static func identity(_ url: URL) -> (id: String, info: [String: Any])? {
    guard url.pathExtension == "app", let bundle = Bundle(url: url), let id = bundle.bundleIdentifier else { return nil }
    return (id, bundle.infoDictionary ?? [:])
  }

  /// 清单里的开关有写成布尔值的，也有写成 "1" 的。
  private static func flag(_ value: Any?) -> Bool { (value as? NSNumber)?.boolValue ?? (value as? NSString)?.boolValue ?? false }

  /// 访达里显示的名称，随系统语言；用户打开了「显示扩展名」时去掉后缀。
  private static func name(of url: URL) -> String {
    let name = FileManager.default.displayName(atPath: url.path)
    return name.hasSuffix(".app") ? String(name.dropLast(4)) : name
  }

  private static func sorted(_ names: [String: String]) -> [[String: Any]] {
    names.sorted { $0.value.localizedStandardCompare($1.value) == .orderedAscending }.map { ["id": $0.key, "name": $0.value] }
  }
}
