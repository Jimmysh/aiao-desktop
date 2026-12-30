import AppKit
import ApplicationServices

/// 一帧画面的取景：画面左上角相对窗口左上角的位置（点），以及每点多少像素。
/// 平时就是窗口本身；弹出菜单伸到窗口外面时，画面从更靠左上的位置开始。
struct Framing: Equatable {
  let offset: CGPoint
  let scale: CGFloat
}

/// 画面里的一个系统窗口：目标窗口，或它自己弹出的菜单。
struct Pane: Equatable {
  let id: CGWindowID
  let frame: CGRect
  /// 看得见的部分。菜单窗口的四周常常留着一圈透明的边，点在那里应该落到下面的窗口。
  var body: CGRect

  init(id: CGWindowID, frame: CGRect, body: CGRect? = nil) {
    self.id = id
    self.frame = frame
    self.body = body ?? frame
  }
}

/// 把桌面发来的鼠标和键盘变成系统事件，只投递给目标窗口所属的进程（D-36）。
/// 不移动这台 Mac 的指针，也不会落到别的应用：窗口被盖住时，盖在上面的窗口收不到。
/// 记着按下的鼠标键和按键，断开时逐个松开。同一个应用的几个窗口共用一份，各自的采集队列都会用到它，所以要加锁。
final class Input {
  /// 系统把一个键盘事件里的文字限制在 20 个 UTF-16 码元以内。
  private static let textLimit = 20
  private static let clickDistance = 4.0
  private static let outside = 1000.0

  private static var all: [pid_t: Input] = [:]
  private static let allLock = NSLock()
  static func of(_ process: pid_t) -> Input {
    allLock.withLock {
      let input = all[process] ?? Input(process: process)
      all[process] = input
      return input
    }
  }

  private let lock = NSLock()
  private let process: pid_t
  private var pressed: [CGMouseButton: Pane] = [:]
  private var keys: Set<CGKeyCode> = []
  private var last = CGPoint.zero
  private var click = (button: CGMouseButton.left, at: CGPoint.zero, since: 0.0, count: 0)
  private var scrolled = CGVector.zero
  private var number = 0
  private let app: AXUIElement
  /// 目标应用正按「在用」的状态处理输入，是这里告诉它的；结束操作时要还原。
  private var engaged = false
  private var window: CGWindowID = 0
  private var turns = 0

  /// 每次动手加一；用来判断「松手」之后有没有再操作。
  var turn: Int { lock.withLock { turns } }
  /// 正在操作这个应用的哪个窗口；没有在操作就是空。
  var using: CGWindowID? { lock.withLock { engaged ? window : nil } }

  private init(process: pid_t) {
    self.process = process
    app = AXUIElementCreateApplication(process)
    // 目标应用卡住时不跟着一起卡住。
    AXUIElementSetMessagingTimeout(app, 0.25)
  }

  static var permitted: Bool { AXIsProcessTrusted() }

  private func post(_ event: CGEvent?, _ modifiers: Int = 0) {
    guard let event else { return }
    // 系统默认带上这台 Mac 自己正按着的修饰键，只留方向键一类按键固有的标记，其余以桌面发来的为准。
    var flags = event.flags.intersection([.maskNumericPad, .maskSecondaryFn])
    for (bit, flag) in [CGEventFlags.maskShift, .maskControl, .maskAlternate, .maskCommand].enumerated()
    where modifiers >> bit & 1 == 1 { flags.insert(flag) }
    event.flags = flags
    event.postToPid(process)
  }

  /// 后台窗口认事件，靠的是窗口编号和窗口里的位置，而不是屏幕位置。只有从 NSEvent 换过来的事件两样都带着，
  /// 而且之后不能再改 `location`：一改，窗口里的位置就作废，点击会全部落在窗口左上角。
  private func mouse(
    _ type: NSEvent.EventType, _ button: CGMouseButton, _ point: CGPoint, _ pane: Pane, clicks: Int
  ) -> CGEvent? {
    let make = { [number] (x: CGFloat, y: CGFloat) in
      NSEvent.mouseEvent(
        with: type, location: CGPoint(x: x, y: y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: Int(pane.id), context: nil, eventNumber: number, clickCount: clicks, pressure: clicks > 0 ? 1 : 0
      )?.cgEvent
    }
    number += 1
    // 窗口不是本进程的，换算时纵向按主屏高度翻转；先量出这个高度，结果才是从窗口顶边往下量的位置。
    guard let height = make(0, 0)?.location.y else { return nil }
    let event = make(point.x - pane.frame.minX, height - (point.y - pane.frame.minY))
    event?.setIntegerValueField(.mouseEventButtonNumber, value: Int64(button.rawValue))
    return event
  }

  /// 应用在后台时会丢掉第一次点击，菜单快捷键也不认。所以动手前先告诉它「你在用」，再让目标窗口接收键盘。
  /// 只是这个应用自己这么认为：系统的前台应用、窗口的上下次序和浏览器的焦点都不变。
  private func engage(_ window: Pane?) {
    guard let window else { return }
    turns += 1
    let moved = self.window != window.id
    if engaged && moved { letGo() }
    var active: CFTypeRef?
    let known = AXUIElementCopyAttributeValue(app, kAXFrontmostAttribute as CFString, &active) == .success
    guard !engaged || moved || known && active as? Bool == false else { return }
    engaged = true
    self.window = window.id
    announce(.applicationActivated)
    // 窗口外面的一次空点击：窗口因此接收键盘，里面的控件都不会收到。
    let outside = CGPoint(x: window.frame.minX - Self.outside, y: window.frame.minY - Self.outside)
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] { post(mouse(type, .left, outside, window, clicks: 1)) }
  }

  /// 还原成不在用。这台 Mac 上的人已经切到这个应用时，它是真的在用，不能动。
  func disengage(_ id: CGWindowID) {
    lock.withLock {
      guard engaged, window == id else { return }
      engaged = false
      if NSWorkspace.shared.frontmostApplication?.processIdentifier != process { announce(.applicationDeactivated) }
    }
  }

  /// 要带上窗口编号，不带的话系统会把整个应用的窗口都提到前面，同一台 Mac 上就盖住浏览器了。
  private func announce(_ kind: NSEvent.EventSubtype) {
    NSEvent.otherEvent(
      with: .appKitDefined, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: Int(window), context: nil, subtype: kind.rawValue, data1: 0, data2: 0)?.cgEvent?.postToPid(process)
  }

  private typealias Types = (down: NSEvent.EventType, up: NSEvent.EventType, drag: NSEvent.EventType)
  private static func types(_ button: CGMouseButton) -> Types {
    switch button {
    case .left: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
    case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged)
    default: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged)
    }
  }

  /// `panes` 从前到后排列，最后一个是目标窗口；点在哪个上面就交给哪个，都不在则交给目标窗口。
  func pointer(_ action: String, _ button: CGMouseButton, _ point: CGPoint, _ panes: [Pane], _ modifiers: Int) {
    lock.lock()
    defer { lock.unlock() }
    guard let target = panes.first(where: { $0.body.contains(point) }) ?? panes.last else { return }
    last = point
    switch action {
    case "down":
      engage(panes.last)
      guard pressed[button] == nil else { return }
      count(button, point)
      pressed[button] = target
      post(mouse(Self.types(button).down, button, point, target, clicks: click.count), modifiers)
    case "up":
      guard let pane = pressed.removeValue(forKey: button) else { return }
      post(mouse(Self.types(button).up, button, point, pane, clicks: click.count), modifiers)
    default:
      // 按住时一直属于按下时的那个窗口，拖出去也一样。
      if let (held, pane) = pressed.first {
        return post(mouse(Self.types(held).drag, held, point, pane, clicks: click.count), modifiers)
      }
      post(mouse(.mouseMoved, .left, point, target, clicks: 0), modifiers)
    }
  }

  /// 双击和三击按这台 Mac 的设置判断。
  private func count(_ button: CGMouseButton, _ point: CGPoint) {
    let now = uptime()
    let near = abs(point.x - click.at.x) <= Self.clickDistance && abs(point.y - click.at.y) <= Self.clickDistance
    let again = click.button == button && near && now - click.since <= NSEvent.doubleClickInterval * 1000
    click = (button, point, now, again ? click.count + 1 : 1)
  }

  /// `dx`、`dy` 按浏览器的方向：向下、向右为正，与系统事件相反。不足一点的留到下一次。
  func scroll(_ dx: Double, _ dy: Double, _ point: CGPoint, _ panes: [Pane], _ modifiers: Int) {
    lock.lock()
    defer { lock.unlock() }
    guard let target = panes.first(where: { $0.body.contains(point) }) ?? panes.last else { return }
    scrolled.dx -= dx
    scrolled.dy -= dy
    let x = scrolled.dx.rounded(.towardZero), y = scrolled.dy.rounded(.towardZero)
    guard x != 0 || y != 0 else { return }
    scrolled.dx -= x
    scrolled.dy -= y
    // 滚动事件没有对应的 NSEvent 构造方法：借鼠标移动带上窗口和位置，再换成滚动。写整数格会连带改写另外两组，所以它在前面。
    let event = mouse(.mouseMoved, .left, point, target, clicks: 0)
    event?.type = .scrollWheel
    event?.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
    for (delta, lines, fixed, pixels) in [
      (y, CGEventField.scrollWheelEventDeltaAxis1, .scrollWheelEventFixedPtDeltaAxis1, .scrollWheelEventPointDeltaAxis1),
      (x, .scrollWheelEventDeltaAxis2, .scrollWheelEventFixedPtDeltaAxis2, .scrollWheelEventPointDeltaAxis2),
    ] as [(Double, CGEventField, CGEventField, CGEventField)] {
      event?.setIntegerValueField(lines, value: Int64(delta / 10))
      event?.setDoubleValueField(fixed, value: delta / 10)
      event?.setIntegerValueField(pixels, value: Int64(delta))
    }
    post(event, modifiers)
  }

  func key(_ code: CGKeyCode, down: Bool, _ window: Pane, _ modifiers: Int) {
    lock.lock()
    defer { lock.unlock() }
    if !down && keys.remove(code) == nil { return }
    if down { engage(window) }
    let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
    if down && !keys.insert(code).inserted { event?.setIntegerValueField(.keyboardEventAutorepeat, value: 1) }
    post(event, modifiers)
  }

  /// 桌面已经组好的文字直接上屏，不经过这台 Mac 的键位。
  func text(_ text: String, _ window: Pane) {
    lock.lock()
    defer { lock.unlock() }
    engage(window)
    var chunk: [UInt16] = []
    for character in text {
      let units = Array(character.utf16)
      if chunk.count + units.count > Self.textLimit {
        type(chunk)
        chunk = []
      }
      chunk += units
    }
    type(chunk)
  }

  private func type(_ units: [UInt16]) {
    guard !units.isEmpty else { return }
    // 有的应用按键位认空格（播放、预览），其余文字没有对应的键位。
    let code: CGKeyCode = units == [32] ? 49 : 0
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
      event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      post(event)
    }
  }

  /// 松开还按着的键；这期间已经换到另一个窗口操作时，换的那一刻就松开过了。
  func release(_ id: CGWindowID) { lock.withLock { if window == id { letGo() } } }

  private func letGo() {
    for (button, pane) in pressed { post(mouse(Self.types(button).up, button, last, pane, clicks: click.count)) }
    pressed = [:]
    for code in keys { post(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)) }
    keys = []
    scrolled = .zero
  }
}
