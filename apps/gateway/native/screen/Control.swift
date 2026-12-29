import AppKit
import ApplicationServices

/// 窗口的样子：三颗窗口按钮在哪里、能不能改大小和最小化。位置从窗口左上角算（点）。
struct Look: Equatable {
  /// 关闭、最小化、缩放；窗口没有哪一颗就是空。
  var buttons: [CGRect?] = []
  var resizable = false
  var minimizable = false
}

/// 目标窗口的大小、最小化、窗口按钮与输入光标（ADESK-US-220）。只用公开的辅助功能接口，要有「辅助功能」授权。
/// 目标应用卡住时这些调用会一直等，所以全部放在自己的队列上，不拖住画面和鼠标键盘。
final class Control {
  private let queue = DispatchQueue(label: "io.aiao.mica.screen.control", qos: .userInteractive)
  private let process: pid_t
  private let id: CGWindowID
  private let app: AXUIElement
  private var window: AXUIElement?

  init(process: pid_t, window: CGWindowID) {
    self.process = process
    id = window
    app = AXUIElementCreateApplication(process)
    AXUIElementSetMessagingTimeout(app, 1)
  }

  /// 改成 `size`，回来时带上目标应用实际用的大小：它有自己的最小尺寸，也可能完全不许改。
  func resize(_ size: CGSize, done: @escaping (CGSize?) -> Void) {
    queue.async { [self] in
      guard let window = find(), let frame = Self.frame(window) else { return done(nil) }
      // 系统不让窗口盖住程序坞或伸出屏幕，会悄悄改小；先往回挪，再放大。
      let area = DispatchQueue.main.sync { Windows.usable(frame) }
      let fit = CGSize(width: min(size.width, area.width), height: min(size.height, area.height))
      let origin = CGPoint(
        x: max(area.minX, min(frame.minX, area.maxX - fit.width)),
        y: max(area.minY, min(frame.minY, area.maxY - fit.height)))
      if origin != frame.origin { Self.set(window, kAXPositionAttribute, .cgPoint, origin) }
      Self.set(window, kAXSizeAttribute, .cgSize, fit)
      done(Self.frame(window)?.size)
    }
  }

  func minimize() {
    queue.async { [self] in
      if let window = find() { AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanTrue) }
    }
  }

  /// 按下关闭按钮。应用可能先问要不要保存，窗口这时还在。
  func close() {
    queue.async { [self] in
      guard let window = find(), let button: AXUIElement = Self.get(window, kAXCloseButtonAttribute) else { return }
      AXUIElementPerformAction(button, kAXPressAction as CFString)
    }
  }

  /// 不在屏幕上的窗口是不是已经被关掉。有的应用关窗只是藏起来，窗口编号一直都在；
  /// 最小化或在另一个桌面空间里的窗口仍然答话，不会被当成关了。
  func closed(done: @escaping (Bool) -> Void) {
    queue.async { [self] in
      guard let window else { return done(false) }
      var role: CFTypeRef?
      done(AXUIElementCopyAttributeValue(window, kAXRoleAttribute as CFString, &role) == .invalidUIElement)
    }
  }

  /// 这个应用的另一个窗口是独立的窗口，还是附着的面板；辅助功能里还没有它时为空。
  func standalone(_ row: Row, done: @escaping (Bool?) -> Void) {
    queue.async { [self] in
      guard let window = match(row.frame).first else { return done(nil) }
      let button: AXUIElement? = Self.get(window, kAXCloseButtonAttribute)
      done(button != nil || Self.get(window, kAXSubroleAttribute) == kAXStandardWindowSubrole)
    }
  }

  /// 让窗口重新出现：从程序坞里还原；应用被隐藏时先显示出来；窗口被关掉、只是藏起来时（微信的主窗口就是这样），
  /// 和点一下程序坞图标一样请应用自己打开。
  /// 系统和应用会趁机把自己放到最前面，同一台 Mac 上就盖住了浏览器，所以再把原来在前面的应用和窗口提回来。
  func restore() {
    queue.async { [self] in
      let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
      let other = front.map(AXUIElementCreateApplication)
      if let other { AXUIElementSetMessagingTimeout(other, 0.25) }
      let before: AXUIElement? = other.flatMap { Self.get($0, kAXFocusedWindowAttribute) }
      let owner = NSRunningApplication(processIdentifier: process)
      if owner?.isHidden == true { owner?.unhide() }
      if let window = find() {
        AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
      } else if let url = owner?.bundleURL {
        let options = NSWorkspace.OpenConfiguration()
        options.activates = false
        options.addsToRecentItems = false
        NSWorkspace.shared.openApplication(at: url, configuration: options)
      }
      guard let other, front != process else { return }
      for _ in 0..<30 {
        usleep(50_000)
        if case .visible = Windows.state(id) { break }
      }
      // 应用把自己切到前台往往比窗口出现晚一点。
      for _ in 0..<3 {
        if NSWorkspace.shared.frontmostApplication?.processIdentifier == process {
          AXUIElementSetAttributeValue(other, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        }
        if let before { AXUIElementPerformAction(before, kAXRaiseAction as CFString) }
        usleep(100_000)
      }
    }
  }

  func look(done: @escaping (Look?) -> Void) {
    queue.async { [self] in
      guard let window = find(), let frame = Self.frame(window) else { return done(nil) }
      let settable = { (name: String) -> Bool in
        var value: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(window, name as CFString, &value) == .success && value.boolValue
      }
      let buttons = [kAXCloseButtonAttribute, kAXMinimizeButtonAttribute, kAXZoomButtonAttribute].map { name -> CGRect? in
        guard let button: AXUIElement = Self.get(window, name) else { return nil }
        return Self.frame(button)?.offsetBy(dx: -frame.minX, dy: -frame.minY)
      }
      done(Look(buttons: buttons, resizable: settable(kAXSizeAttribute), minimizable: buttons[1] != nil))
    }
  }

  /// 按编号找窗口的公开接口没有，用位置和大小去对；几个窗口完全重叠时再看标题。
  private func find() -> AXUIElement? {
    if let window, Self.frame(window) != nil { return window }
    guard let known = Windows.describe(id) else { return nil }
    let same = match(known.frame)
    window = same.count > 1 ? same.first { Self.get($0, kAXTitleAttribute) == known.title } ?? same[0] : same.first
    return window
  }

  private func match(_ known: CGRect) -> [AXUIElement] {
    let all: [AXUIElement] = Self.get(app, kAXWindowsAttribute) ?? []
    return all.filter { element in
      guard let frame = Self.frame(element) else { return false }
      return abs(frame.minX - known.minX) <= 2 && abs(frame.minY - known.minY) <= 2
        && abs(frame.width - known.width) <= 2 && abs(frame.height - known.height) <= 2
    }
  }

  private static func get<Value>(_ element: AXUIElement, _ name: String) -> Value? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value as? Value
  }

  private static func set<Value>(_ element: AXUIElement, _ name: String, _ type: AXValueType, _ value: Value) {
    var value = value
    guard let boxed = AXValueCreate(type, &value) else { return }
    AXUIElementSetAttributeValue(element, name as CFString, boxed)
  }

  static func frame(_ element: AXUIElement) -> CGRect? {
    guard let position: AXValue = get(element, kAXPositionAttribute), let extent: AXValue = get(element, kAXSizeAttribute)
    else { return nil }
    var frame = CGRect.zero
    guard AXValueGetValue(position, .cgPoint, &frame.origin), AXValueGetValue(extent, .cgSize, &frame.size) else { return nil }
    return frame
  }
}
