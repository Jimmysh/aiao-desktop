// 远程窗口验收用的测试窗口（ADESK-US-220）。逐行读标准输入的命令：
//   scroll | still | flip <页数> <间隔毫秒> | resize <宽> <高> | minimize | restore | close | open | quit
//   board 退到后台并换成输入板：上半是记录鼠标和按键的面板（右键有菜单），左下是文本框，右下是弹出列表
//   events 取走上次以来收到的操作，连同文本框内容和输入光标的位置、窗口的大小与状态、这个应用是否认为自己在用、系统的前台应用是不是它
//   min <宽> <高>  窗口最小能缩到多小
//   spawn  之后在面板上双击会新开一个窗口，它收到的操作名字前面带 child-
//   keep   之后关闭窗口只是把它藏起来，与微信的主窗口一致
// 启动后与每条命令执行后各回一行 JSON：窗口编号与内容像素尺寸。flip 翻完才回，并停在最后一页。
import AppKit

final class Chart: NSView {
  var offset = 0
  /// 大于 0 时画密集的小字，每页内容都不同；码控最容易在这种画面上丢帧或变糊。
  var page = 0
  override var isFlipped: Bool { true }

  private func drawPage() {
    NSColor.white.setFill()
    bounds.fill()
    let glyphs = Array("Il1O0rnm8B远程窗口清晰度核对微小文字龘齉0123456789#%&@")
    let style: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 9), .foregroundColor: NSColor.black,
    ]
    var seed = UInt32(page) &* 2_654_435_761
    for row in 0..<Int(bounds.height / 12) {
      var line = "\(page).\(row) "
      for _ in 0..<Int(bounds.width / 8) {
        seed = seed &* 1_664_525 &+ 1_013_904_223
        line.append(glyphs[Int(seed >> 16) % glyphs.count])
      }
      (line as NSString).draw(at: NSPoint(x: 8, y: CGFloat(row * 12)), withAttributes: style)
    }
    // 左下角八个方块是页码的二进制，低位在左，脚本从收到的画面里读回看到了哪些页。
    for bit in 0..<8 {
      (page >> bit & 1 == 1 ? NSColor.black : NSColor.white).setFill()
      NSRect(x: CGFloat(40 + bit * 16), y: bounds.height - 16, width: 16, height: 16).fill()
    }
  }

  /// 固定测试图：从 9 到 14 磅的中英文、细线和色块；滚动时整体上移并显示帧号。
  override func draw(_ dirty: NSRect) {
    if page > 0 { return drawPage() }
    NSColor.white.setFill()
    bounds.fill()
    var y = CGFloat(12 - offset % 400)
    for row in 0..<80 {
      let size = CGFloat(9 + row % 6)
      let text = "\(row + offset / 400 * 80)  \(Int(size))pt  Il1 O0 rn m 8B 远程窗口：清晰度核对，微小文字「龘齉」 0123456789"
      let color = row % 5 == 4 ? NSColor.systemRed : NSColor.black
      (text as NSString).draw(
        at: NSPoint(x: 16, y: y),
        withAttributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: color])
      y += size + 7
    }
    for index in 0..<24 {
      (index % 2 == 0 ? NSColor.black : NSColor.white).setFill()
      NSRect(x: bounds.width - 40 + CGFloat(index), y: 12, width: 1, height: 40).fill()
    }
  }
}

/// 收到的操作。位置从窗口左上角（含标题栏）算起，和画面里的位置可以直接比较。
var events: [[Any]] = []

final class Pad: NSView {
  /// 加在操作名字前面，区分是哪个窗口收到的。
  var prefix = ""
  /// 双击时执行。
  var opens: (() -> Void)?
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }

  private func note(_ name: String, _ event: NSEvent) {
    let point = event.locationInWindow
    events.append([prefix + name, point.x, window!.frame.height - point.y, event.clickCount, event.buttonNumber])
  }

  override func mouseDown(with event: NSEvent) {
    note("down", event)
    if event.clickCount == 2 { opens?() }
  }
  override func mouseDragged(with event: NSEvent) { note("drag", event) }
  override func mouseUp(with event: NSEvent) { note("up", event) }
  override func rightMouseDown(with event: NSEvent) {
    note("down", event)
    super.rightMouseDown(with: event)
  }
  override func scrollWheel(with event: NSEvent) { events.append(["scroll", event.scrollingDeltaX, event.scrollingDeltaY]) }
  override func keyDown(with event: NSEvent) { events.append([prefix + "key", Int(event.keyCode)]) }
  override func keyUp(with event: NSEvent) { events.append([prefix + "keyup", Int(event.keyCode)]) }

  override func menu(for event: NSEvent) -> NSMenu? {
    let menu = NSMenu()
    for item in 0..<4 { menu.addItem(withTitle: "Item \(item)", action: #selector(pick), keyEquivalent: "").target = self }
    return menu
  }
  @objc func pick(_ item: NSMenuItem) { events.append(["pick", item.title]) }
}

/// 输入板占满窗口，各部分随窗口大小变化。
final class Board: NSView {
  let pad = Pad()
  let text = NSTextView()
  let list = NSPopUpButton()

  init() {
    super.init(frame: .zero)
    text.isVerticallyResizable = false
    text.allowsUndo = true
    list.addItems(withTitles: ["One", "Two", "Three"])
    list.target = self
    list.action = #selector(choose)
    subviews = [pad, text, list]
  }
  required init?(coder: NSCoder) { nil }

  @objc func choose() { events.append(["choose", list.titleOfSelectedItem ?? ""]) }

  override func layout() {
    let half = (bounds.height / 2).rounded()
    pad.frame = NSRect(x: 0, y: half, width: bounds.width, height: bounds.height - half)
    text.frame = NSRect(x: 0, y: 0, width: bounds.width / 2, height: half)
    list.frame = NSRect(x: bounds.width / 2 + 20, y: half - 60, width: 140, height: 30)
    super.layout()
  }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate {
  var window: NSWindow!
  var child: NSWindow?
  var keep = false
  let chart = Chart()
  let board = Board()
  var link: CADisplayLink?

  func applicationDidFinishLaunching(_ note: Notification) {
    let main = NSMenu(), item = NSMenuItem(), edit = NSMenu(title: "Edit")
    for (title, action, key) in [("Select All", "selectAll:", "a"), ("Undo", "undo:", "z")] {
      edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
    }
    item.submenu = edit
    main.addItem(item)
    NSApp.mainMenu = main
    open()
    report("ready")
    Thread {
      while let line = readLine() { DispatchQueue.main.async { self.run(line.split(separator: " ").map(String.init)) } }
      exit(0)
    }.start()
  }

  func open() {
    window = NSWindow(
      contentRect: NSRect(x: 80, y: 120, width: 701, height: 501),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "AIAO-SCREEN-TEST-TITLE"
    window.isReleasedWhenClosed = false
    window.animationBehavior = .none
    window.contentView = chart
    window.delegate = self
    window.orderFrontRegardless()
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if keep { sender.orderOut(nil) }
    return !keep
  }

  func spawn() {
    let child = NSWindow(
      contentRect: NSRect(x: window.frame.minX + 60, y: window.frame.maxY - 40 - 288, width: 420, height: 260),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    child.title = "AIAO-SCREEN-TEST-CHILD"
    child.isReleasedWhenClosed = false
    child.animationBehavior = .none
    let pad = Pad()
    pad.prefix = "child-"
    child.contentView = pad
    child.initialFirstResponder = pad
    child.makeKeyAndOrderFront(nil)
    self.child = child
  }

  /// 文本框里输入光标的位置，从窗口左上角算。
  var caret: [CGFloat] {
    let rect = window.convertFromScreen(board.text.firstRect(forCharacterRange: board.text.selectedRange(), actualRange: nil))
    return [rect.minX, window.frame.height - rect.maxY, rect.width, rect.height]
  }

  func report(_ command: String) {
    // 用屏幕的倍数：窗口刚缩小时，它自己的 backingScaleFactor 会短暂报错（2 倍屏上报过 3）。
    let scale = window.screen?.backingScaleFactor ?? window.backingScaleFactor
    let row: [String: Any] = [
      "command": command, "window": window.windowNumber, "width": Int(window.frame.width * scale),
      "height": Int(window.frame.height * scale), "scale": Double(scale), "offset": chart.offset,
    ]
    print(String(data: try! JSONSerialization.data(withJSONObject: row), encoding: .utf8)!)
    fflush(stdout)
  }

  func run(_ words: [String]) {
    switch words.first {
    case "scroll":
      link?.invalidate()
      chart.page = 0
      link = chart.displayLink(target: self, selector: #selector(step))
      link?.add(to: .main, forMode: .common)
    case "still":
      link?.invalidate()
      chart.offset = 0
      chart.page = 0
      chart.needsDisplay = true
    case "flip":
      link?.invalidate()
      return flip(Int(words[1])!, every: Double(words[2])! / 1000)
    case "resize":
      let size = NSSize(width: Double(words[1])!, height: Double(words[2])!)
      window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
    case "min": window.minSize = NSSize(width: Double(words[1])!, height: Double(words[2])!)
    case "spawn": board.pad.opens = { [unowned self] in spawn() }
    case "keep": keep = true
    case "minimize": window.miniaturize(nil)
    case "restore":
      window.deminiaturize(nil)
      window.orderFrontRegardless()
    case "close":
      // 放掉窗口对象，窗口服务里也随之消失，与文稿类应用关窗一致。
      link?.invalidate()
      print("{\"command\":\"close\"}")
      fflush(stdout)
      window.contentView = nil
      window.close()
      window = nil
      return
    case "open": open()
    case "board":
      window.contentView = board
      // 先隐藏再显示：系统把前台还给原来的应用，窗口仍留在屏幕上。
      NSApp.hide(nil)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
        NSApp.unhideWithoutActivation()
        self.report("board")
      }
      return
    case "events":
      let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == getpid()
      let row: [String: Any] = [
        "command": "events", "events": events, "text": board.text.string, "active": NSApp.isActive, "front": front,
        "caret": caret, "size": [window.frame.width, window.frame.height], "minimized": window.isMiniaturized,
        "visible": window.isVisible, "child": child?.isVisible ?? false,
      ]
      events = []
      print(String(data: try! JSONSerialization.data(withJSONObject: row), encoding: .utf8)!)
      fflush(stdout)
      return
    case "quit": exit(0)
    default: break
    }
    report(words.first ?? "")
  }

  func flip(_ pages: Int, every seconds: Double) {
    var left = pages
    Timer.scheduledTimer(withTimeInterval: seconds, repeats: true) { timer in
      self.chart.page += 1
      self.chart.needsDisplay = true
      left -= 1
      guard left == 0 else { return }
      timer.invalidate()
      self.report("flip")
    }
  }

  @objc func step() {
    chart.offset += 5
    chart.needsDisplay = true
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = App()
app.delegate = delegate
app.run()
