import AppKit
import ScreenCaptureKit

/// 窗口的即时状态，由系统窗口列表读出，不需要辅助功能授权。
enum WindowState {
  case gone
  case hidden(CGRect)
  case visible(CGRect)
}

/// 某个应用在屏幕上的一个窗口。
struct Row {
  let id: CGWindowID
  let layer: Int
  let frame: CGRect
  let titled: Bool
}

/// 窗口看得见的部分。
struct Body: Equatable {
  var frame: CGRect
  /// 圆角半径（点）。
  var radius: Double
}

enum Windows {
  /// 正在运行、在 Dock 里出现的应用；不含没有标识的程序。
  static func apps() -> [[String: Any]] {
    var names: [String: String] = [:]
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
      if let id = app.bundleIdentifier { names[id] = names[id] ?? app.localizedName ?? id }
    }
    return names.sorted { $0.value.localizedStandardCompare($1.value) == .orderedAscending }
      .map { ["id": $0.key, "name": $0.value] }
  }

  static func icons(_ ids: Set<String>) -> [String: String] {
    var icons: [String: String] = [:]
    for app in NSWorkspace.shared.runningApplications {
      guard let id = app.bundleIdentifier, ids.contains(id), icons[id] == nil,
        let image = app.icon ?? app.bundleURL.map({ NSWorkspace.shared.icon(forFile: $0.path) })
      else { continue }
      guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 48, pixelsHigh: 48, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
      ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { continue }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = context
      image.draw(in: NSRect(x: 0, y: 0, width: 48, height: 48))
      NSGraphicsContext.restoreGraphicsState()
      if let data = bitmap.representation(using: .png, properties: [:]), data.count <= 16_384 {
        icons[id] = data.base64EncodedString()
      }
    }
    return icons
  }

  static func content(_ done: @escaping (SCShareableContent?) -> Void) {
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, _ in done(content) }
  }

  /// 所选应用的普通窗口，屏幕上的排在前面；没有标题又不在屏幕上的是应用内部用的窗口，不列。
  static func list(_ content: SCShareableContent, apps: Set<String>) -> [[String: Any]] {
    let rows = content.windows.filter { window in
      guard let owner = window.owningApplication, apps.contains(owner.bundleIdentifier) else { return false }
      return window.windowLayer == 0 && window.frame.width >= 40 && window.frame.height >= 40
        && (window.isOnScreen || !(window.title ?? "").isEmpty)
    }
    // 不在屏幕上的里面，应用的主窗口通常最大；桌面直接打开第一个。
    let away = rows.filter { !$0.isOnScreen }.sorted { $0.frame.width * $0.frame.height > $1.frame.width * $1.frame.height }
    return (rows.filter(\.isOnScreen) + away).map { window in
      [
        "id": Int(window.windowID), "app": window.owningApplication!.bundleIdentifier,
        "appName": window.owningApplication!.applicationName, "title": window.title ?? "",
        "width": Int(window.frame.width), "height": Int(window.frame.height), "shown": window.isOnScreen,
      ]
    }
  }

  static func state(_ id: CGWindowID) -> WindowState {
    guard let window = describe(id) else { return .gone }
    return window.shown ? .visible(window.frame) : .hidden(window.frame)
  }

  static func describe(_ id: CGWindowID) -> (frame: CGRect, shown: Bool, title: String, process: pid_t)? {
    // 按编号直接查：窗口列表接口不返回最小化的窗口，会把它误当成已关闭。
    var pointer = UnsafeRawPointer(bitPattern: UInt(id))
    guard let ids = CFArrayCreate(nil, &pointer, 1, nil),
      let row = (CGWindowListCreateDescriptionFromArray(ids) as? [[CFString: Any]])?.first,
      let bounds = row[kCGWindowBounds] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds)
    else { return nil }
    let shown = (row[kCGWindowIsOnscreen] as? Bool) == true
    return (frame, shown, row[kCGWindowName] as? String ?? "", row[kCGWindowOwnerPID] as? pid_t ?? 0)
  }

  /// 这个进程现在在屏幕上的窗口，从前到后。
  static func shown(by process: pid_t) -> [Row] {
    let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[CFString: Any]] ?? []
    return rows.compactMap { row in
      guard row[kCGWindowOwnerPID] as? pid_t == process, let id = row[kCGWindowNumber] as? CGWindowID,
        let layer = row[kCGWindowLayer] as? Int, (row[kCGWindowAlpha] as? Double ?? 0) > 0,
        let bounds = row[kCGWindowBounds] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds)
      else { return nil }
      return Row(id: id, layer: layer, frame: frame, titled: !(row[kCGWindowName] as? String ?? "").isEmpty)
    }
  }

  /// 目标窗口自己弹出的菜单、弹出列表和附着的面板，从前到后；没有就返回空。
  /// 只认排在目标窗口前面、并且挨着它（或挨着已认出的那一层）的窗口：弹出层级的都算，普通层级的要在 `panels` 里。
  /// `apart` 是这个应用另外的独立窗口：它们叠在目标上面时，弹出的东西属于它们。
  static func popups(_ rows: [Row], of id: CGWindowID, panels: Set<CGWindowID>, apart: Set<CGWindowID>) -> [Pane] {
    guard let at = rows.firstIndex(where: { $0.id == id }) else { return [] }
    var panes: [Pane] = []
    // 菜单先于它的子菜单出现，要从后往前认。
    for (index, row) in rows[..<at].enumerated().reversed() {
      let menu = row.layer > 0 && row.layer <= Int(CGWindowLevelForKey(.helpWindow)) && !systemLayers.contains(row.layer)
      let near = { (frame: CGRect) in row.frame.insetBy(dx: -8, dy: -8).intersects(frame) }
      guard menu || panels.contains(row.id), near(rows[at].frame) || panes.contains(where: { near($0.frame) }),
        !rows[index..<at].contains(where: { apart.contains($0.id) && near($0.frame) })
      else { continue }
      panes.insert(Pane(id: row.id, frame: row.frame), at: 0)
    }
    return panes
  }

  /// 程序坞到菜单栏图标之间的层级是系统界面，应用放在菜单栏上的图标也在这里。
  private static let systemLayers = Int(CGWindowLevelForKey(.dockWindow))...Int(CGWindowLevelForKey(.statusWindow))

  /// 锁屏或切到别的用户时不能送画面。
  static var locked: Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
    if (session[kCGSessionOnConsoleKey as String] as? Bool) == false { return true }
    return (session["CGSSessionScreenIsLocked"] as? Bool) == true
  }

  /// 窗口在哪块屏幕上；跨两块屏时取占得多的那块。
  private static func display(_ frame: CGRect) -> CGDirectDisplayID? {
    var displays = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetDisplaysWithRect(frame, 16, &displays, &count)
    let area = { (id: CGDirectDisplayID) -> CGFloat in
      let overlap = CGDisplayBounds(id).intersection(frame)
      return overlap.width * overlap.height
    }
    return displays.prefix(Int(count)).max { area($0) < area($1) }
  }

  private static func scale(of display: CGDirectDisplayID?) -> CGFloat {
    guard let display, let mode = CGDisplayCopyDisplayMode(display), mode.width > 0 else { return 1 }
    return CGFloat(mode.pixelWidth) / CGFloat(mode.width)
  }

  /// 窗口所在屏幕的缩放比例。
  static func scale(_ frame: CGRect) -> CGFloat { scale(of: display(frame)) }

  /// 窗口所在屏幕的实际像素。
  static func screen(_ frame: CGRect) -> CGSize {
    let id = display(frame), size = CGDisplayBounds(id ?? CGMainDisplayID()).size, scale = scale(of: id)
    return CGSize(width: size.width * scale, height: size.height * scale)
  }

  /// 窗口所在屏幕上放得下窗口的范围，不含菜单栏和程序坞。只能在主线程上调用。
  static func usable(_ frame: CGRect) -> CGRect {
    let id = display(frame) ?? CGMainDisplayID(), bounds = CGDisplayBounds(id)
    let key = NSDeviceDescriptionKey("NSScreenNumber")
    guard let screen = NSScreen.screens.first(where: { $0.deviceDescription[key] as? CGDirectDisplayID == id }) else { return bounds }
    let area = screen.visibleFrame, full = screen.frame
    return CGRect(
      x: bounds.minX + area.minX - full.minX, y: bounds.minY + full.maxY - area.maxY, width: area.width, height: area.height)
  }

  /// 窗口看得见的部分：从窗口左上角算的位置和圆角半径（点）。取一张带透明通道的图，从正中往四边量到开始变透明的地方；
  /// 菜单窗口四周透明的边和阴影因此不算在内。圆角按离顶边 4 点处从哪里开始不透明反推。
  static func body(_ window: SCWindow, _ size: CGSize, scale: CGFloat, done: @escaping (Body?) -> Void) {
    guard #available(macOS 14.0, *) else { return done(nil) }
    let configuration = SCStreamConfiguration()
    configuration.width = Int(size.width * scale)
    configuration.height = Int(size.height * scale)
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    configuration.showsCursor = false
    configuration.ignoreShadowsSingleWindow = true
    if #available(macOS 14.2, *) { configuration.includeChildWindows = false }
    SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration) { image, _ in
      guard let image, image.bitsPerPixel == 32, let data = image.dataProvider?.data as Data? else { return done(nil) }
      let alpha = { (x: Int, y: Int) in data[y * image.bytesPerRow + x * 4 + 3] }
      let (x, y) = (image.width / 2, image.height / 2)
      // 菜单正在淡入时整个都是半透明的，所以和正中间比。
      let solid = alpha(x, y) / 4 * 3
      guard solid > 0 else { return done(nil) }
      let left = (0..<x).last { alpha($0, y) < solid }.map { $0 + 1 } ?? 0
      let right = (x..<image.width).first { alpha($0, y) < solid } ?? image.width
      let top = (0..<y).last { alpha(x, $0) < solid }.map { $0 + 1 } ?? 0
      let bottom = (y..<image.height).first { alpha(x, $0) < solid } ?? image.height
      let row = min(bottom - 1, top + Int(4 * scale))
      let inset = CGFloat((left..<x).first { alpha($0, row) >= solid }.map { $0 - left } ?? 0) / scale
      let depth = 4 + 0.5 / scale
      done(
        Body(
          frame: CGRect(
            x: CGFloat(left) / scale, y: CGFloat(top) / scale, width: CGFloat(right - left) / scale,
            height: CGFloat(bottom - top) / scale),
          radius: inset == 0 ? 0 : (inset + depth + (2 * inset * depth).squareRoot()).rounded(.up)))
    }
  }
}
