import ScreenCaptureKit

/// 一路系统采集。平时采集目标窗口本身；它弹出菜单时另起一路，把窗口和菜单一起采下来。
/// 每一路有自己固定的取景，菜单开合时画面属于哪一路、点击该落在哪里都不会弄混。
private final class Scene {
  let stream: SCStream
  let view: View
  /// 采集缓冲区的像素尺寸；窗口可以比它小，每帧自己说明占了多少。
  var buffer: CGSize
  /// 系统确认采集已经开始；在这之前改配置会被悄悄忽略。
  var running = false

  init(stream: SCStream, view: View, buffer: CGSize) {
    self.stream = stream
    self.view = view
    self.buffer = buffer
  }
}

/// 画面里有什么：取景、画面的像素尺寸、目标窗口的大小（点），以及弹出的菜单（从窗口左上角算）。
private struct View: Equatable {
  let framing: Framing
  let size: CGSize
  let window: CGSize
  var panes: [Body] = []
}

/// 一份取得的画面；`at` 是取得它的墙上时间，`since` 用来量它停了多久。
private struct Picture {
  let image: CVPixelBuffer
  let at: Double
  let since: Double
  let view: View
}

/// 一次查看：采集单个窗口、按浏览器的确认限流编码，并跟踪窗口的尺寸和状态；本人开启为「可操作」时，
/// 还把桌面发来的输入交给这个窗口。所有状态只在 `queue` 上读写。
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
  /// 已送出、浏览器还没画完的帧数上限。到上限就不再编码，只留最新一份画面，所以旧画面不会积压。
  private static let window = 6
  /// H.264 硬件编码器的尺寸上限；更大的窗口按比例缩小。
  private static let limit = CGSize(width: 4096, height: 2304)
  /// 比这还矮的不是独立的窗口（点）。
  private static let least = 40.0
  private static let tick = DispatchTimeInterval.milliseconds(100)
  /// 画面停下多少毫秒后补清晰。先补两次；都被码控丢掉时才有后两次，那时额度已经缓过来。总数固定，不会一直重编。
  private static let refineAfter = [120.0, 120.0, 600.0, 1800.0]
  /// 一直编不出画面时，先换一个编码器，还是不行就结束并说明，不让对方对着旧画面当成实时。
  private static let rebuildAfter = 500.0
  private static let giveUpAfter = 3000.0

  private let session: UInt32
  private let id: CGWindowID
  private let app: String
  /// 本人开启为「可操作」：只有这时才查看和改动窗口本身，才认输入光标。
  private let controllable: Bool
  private let output: Output
  private let done: () -> Void
  private let queue = DispatchQueue(label: "io.aiao.mica.screen.capture", qos: .userInteractive)
  private var timer: DispatchSourceTimer?
  private var activity: NSObjectProtocol?
  private var process: pid_t = 0
  /// 目标窗口本身的一路，查看期间一直开着。
  private var base: Scene?
  private var starting = false
  /// 带着菜单的一路：`opening` 是正在启动的，出了第一帧才换上去。
  private var overlay: Scene?
  private var opening: Scene?
  private var popups: [Pane] = []
  /// 量过的菜单窗口：多大时、看得见的是哪一块（从它自己的左上角算）。
  private var bodies: [CGWindowID: (size: CGSize, body: Body)] = [:]
  /// 同一应用另外的普通窗口：真是独立的窗口，假是附着的面板；还没问清的不在里面。
  private var others: [CGWindowID: Bool] = [:]
  /// 问过几次还没有答案；刚出现的窗口，辅助功能里可能还没有它。
  private var asked: [CGWindowID: Int] = [:]
  /// 上一次核对时屏幕上的独立窗口，从前到后，含目标自己。
  private var stack: [CGWindowID] = []
  /// 上一次核对时这个应用另外的普通窗口；其中 `fresh` 是正在操作目标时冒出来、还没告诉桌面的。
  private var present: Set<CGWindowID>?
  private var fresh: Set<CGWindowID> = []
  private var frame = CGRect.zero
  private var input: Input?
  private var blocked: String?
  private var control: Control?
  /// 桌面正在改窗口大小：这段时间用整块屏幕那么大的缓冲区，窗口每变一次不必重建采集和编码器。
  private var room = CGSize.zero
  private var roomUntil = 0.0
  /// 报告过的窗口样子；改大小之后的一小会儿，系统窗口列表里可能还是旧尺寸，先不按它报告。
  private var look = Look()
  private var radius: Double?
  private var shape: NSDictionary?
  private var quietUntil = 0.0
  private var lookedAt = 0.0
  private var askedAt = 0.0
  private var carets = CaretFinder()
  private var caret: CGRect?
  /// 送出过的取景和它从第几帧起生效；桌面的点击带着帧号，按那一帧换算。
  private var framings: [(from: UInt32, framing: Framing)] = []
  /// 最近一次告诉桌面的取景；只在编码器回调里读写。
  private var told: View?
  private var encoder: Encoder?
  private var sequence: UInt32 = 0
  private var inFlight = 0
  private var latest: Picture?
  /// 目标窗口本身的最近一份画面；菜单收起后马上换回它，不用等窗口再变化。
  private var plain: Picture?
  private var dirty = false
  private var wantKey = true
  private var refinements = 0
  /// 最近一份画面已经有一帧补清晰的送出。
  private var sharp = false
  /// 从什么时候起一直没有编出画面；`rebuilt` 表示这期间已经换过一次编码器。
  private var failing: Double?
  private var rebuilt = false
  private var state = ""
  private var missing = 0
  private var ended = false

  init(session: UInt32, window: CGWindowID, app: String, control: Bool, output: Output, done: @escaping () -> Void) {
    self.session = session
    self.id = window
    self.app = app
    controllable = control
    self.output = output
    self.done = done
  }

  func start() {
    queue.async { [self] in
      // 没有人在这台 Mac 旁边时，空闲熄屏会让画面中断；只在有人查看时保持点亮，结束就恢复原来的设置。
      activity = ProcessInfo.processInfo.beginActivity(
        options: [.userInitiated, .idleDisplaySleepDisabled, .latencyCritical], reason: "Remote window")
      // 窗口一开始可能就收在程序坞里，要先能还原它，所以不等采集开始。
      if let owner = Windows.describe(id)?.process, NSRunningApplication(processIdentifier: owner)?.bundleIdentifier == app {
        process = owner
        if controllable { control = Control(process: owner, window: id) }
      }
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now(), repeating: Self.tick)
      timer.setEventHandler { [weak self] in self?.check() }
      timer.resume()
      self.timer = timer
    }
  }

  func acknowledge(_ count: Int) {
    queue.async { [self] in
      inFlight = max(0, inFlight - count)
      pump()
    }
  }

  /// 浏览器的解码器重建了：之前的帧都不算数，从最新画面重新给一个关键帧。
  func refresh() {
    queue.async { [self] in
      inFlight = 0
      wantKey = true
      dirty = latest != nil
      pump()
    }
  }

  func stop() { queue.async { [self] in finish(nil) } }

  private func finish(_ reason: String?) {
    guard !ended else { return }
    ended = true
    timer?.cancel()
    if let activity { ProcessInfo.processInfo.endActivity(activity) }
    halt()
    encoder?.finish()
    encoder = nil
    if let reason { output.json(["event": "ended", "session": session, "reason": reason]) }
    done()
  }

  /// 停掉全部采集，并松开还按着的键。
  private func halt() {
    letGo()
    for scene in [base, overlay, opening] { scene?.stream.stopCapture { _ in } }
    base = nil
    overlay = nil
    opening = nil
    popups = []
    stack = []
    present = nil
    fresh = []
    latest = nil
    plain = nil
    room = .zero
    moved(nil)
  }

  private func report(_ next: String) -> Bool {
    guard state != next else { return false }
    state = next
    output.json(["event": "status", "session": session, "state": next])
    return true
  }

  /// 定时核对窗口：不在了就结束，锁屏或不在屏幕上就停发并说明，尺寸变了就跟上，静止了就补清晰。
  /// 丢掉的一帧也在这里补：窗口静止时不会再来新画面，不补的话对方会一直停在旧画面上。
  private func check() {
    guard !ended else { return }
    if Windows.locked { return withhold("locked") }
    switch Windows.state(id) {
    case .gone:
      // 退出应用时窗口先消失、进程后结束，多等几次再判断是关了窗口还是退出了应用。
      missing += 1
      let exited = process != 0 && kill(process, 0) != 0
      if exited { finish("quit") } else if missing >= 6 { finish("closed") }
    case .hidden(let frame):
      missing = 0
      withhold("offscreen")
      // 一开始就不在屏幕上也报告一次：桌面由此知道可以请它还原。
      if controllable && shape == nil { publish(frame.size) }
      guard uptime() - askedAt > 1000 else { return }
      askedAt = uptime()
      control?.closed { [weak self] yes in if yes { self?.queue.async { self?.finish("closed") } } }
    case .visible(let frame):
      missing = 0
      self.frame = frame
      if state != "live" { begin(frame) } else { follow(frame) }
      if state == "live" {
        watchSiblings()
        watchShape()
      }
      pump()
      settleDown()
    }
  }

  private func withhold(_ next: String) {
    guard report(next) else { return }
    dirty = false
    halt()
  }

  private func pixels(_ frame: CGRect) -> CGSize {
    let scale = Windows.scale(frame)
    let full = CGSize(width: (frame.width * scale).rounded(), height: (frame.height * scale).rounded())
    let fit = min(1, Self.limit.width / full.width, Self.limit.height / full.height)
    return CGSize(width: max(2, (full.width * fit).rounded(.down)), height: max(2, (full.height * fit).rounded(.down)))
  }

  /// 编码尺寸必须是偶数。补出来的一行或一列不缩放内容，由浏览器裁掉。
  private static func even(_ size: CGSize) -> CGSize {
    CGSize(width: (Int(size.width) + 1) & ~1, height: (Int(size.height) + 1) & ~1)
  }

  private func configuration(_ size: CGSize, whole: Bool) -> SCStreamConfiguration {
    let configuration = SCStreamConfiguration()
    configuration.width = Int(size.width)
    configuration.height = Int(size.height)
    configuration.scalesToFit = !whole
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 120)
    configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    configuration.colorSpaceName = CGColorSpace.sRGB
    configuration.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
    configuration.showsCursor = false
    configuration.queueDepth = 5
    if #available(macOS 14.0, *) {
      // 不用 `.best`：缓冲区比窗口大时，它会让目标应用按 3 倍重画再缩回来，字会变糊。
      configuration.captureResolution = .automatic
      configuration.ignoreShadowsSingleWindow = true
      configuration.ignoreShadowsDisplay = true
    }
    // 系统默认把附着的菜单一起画进来，并把整张画面缩小去容纳它，点击就对不上了；菜单由 `overlay` 单独取景。
    if #available(macOS 14.2, *) { configuration.includeChildWindows = false }
    return configuration
  }

  private func buffer(_ frame: CGRect) -> CGSize {
    let size = pixels(frame)
    return Self.even(CGSize(width: max(size.width, room.width), height: max(size.height, room.height)))
  }

  /// 窗口的实际像素没有超过编码器上限，画面不用缩小。
  private func whole(_ frame: CGRect) -> Bool { pixels(frame).width >= (frame.width * Windows.scale(frame)).rounded() }

  private func begin(_ frame: CGRect) {
    guard !starting else { return }
    starting = true
    Windows.content { [weak self] content in
      guard let self else { return }
      let target = content?.windows.first { $0.windowID == self.id && $0.owningApplication?.bundleIdentifier == self.app }
      self.queue.async { self.launch(target, available: content != nil, frame) }
    }
  }

  private func launch(_ target: SCWindow?, available: Bool, _ frame: CGRect) {
    starting = false
    guard !ended else { return }
    guard let target else { return finish(available ? "closed" : "unavailable") }
    // 查窗口期间可能已锁屏或离开屏幕：这时不启动采集，等下一次检查再决定。
    guard !Windows.locked, case .visible = Windows.state(id) else { return }
    process = target.owningApplication?.processID ?? 0
    if input == nil { input = Input.of(process) }
    if controllable && control == nil { control = Control(process: process, window: id) }
    let size = pixels(frame), buffer = buffer(frame)
    let filter = SCContentFilter(desktopIndependentWindow: target)
    let view = View(framing: Framing(offset: .zero, scale: size.width / frame.width), size: size, window: frame.size)
    guard let scene = scene(filter, configuration(buffer, whole: whole(frame)), view, buffer) else {
      return finish("unavailable")
    }
    base = scene
    inFlight = 0
    failing = nil
    prepare(Int(buffer.width), Int(buffer.height))
    _ = report("live")
    watchShape()
    if controllable && radius == nil { measureRadius(target) }
    run(scene) { [weak self] in self?.finish("unavailable") }
  }

  /// 窗口圆角多大。量的时候窗口大小变了，量出来的不准，过一会儿再量。
  private func measureRadius(_ target: SCWindow) {
    let frame = frame
    Windows.body(target, frame.size, scale: Windows.scale(frame)) { [weak self] body in
      self?.queue.async {
        guard let self, !self.ended else { return }
        guard self.frame.size == frame.size else {
          return self.queue.asyncAfter(deadline: .now() + 1) { if self.state == "live" { self.measureRadius(target) } }
        }
        self.radius = body?.radius
        self.publish(frame.size)
      }
    }
  }

  private func scene(_ filter: SCContentFilter, _ configuration: SCStreamConfiguration, _ view: View, _ buffer: CGSize) -> Scene? {
    let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
    guard (try? stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)) != nil else { return nil }
    return Scene(stream: stream, view: view, buffer: buffer)
  }

  private func run(_ scene: Scene, failed: @escaping () -> Void) {
    scene.stream.startCapture { [weak self] error in
      self?.queue.async {
        guard let self, [self.base, self.overlay, self.opening].contains(where: { $0 === scene }) else { return }
        if error != nil { failed() } else { scene.running = true }
      }
    }
  }

  /// 缓冲区跟上窗口的大小。窗口占了缓冲区多少由每一帧自己说明，所以这里慢一点也不会显示错。
  private func follow(_ frame: CGRect) {
    if room != .zero, uptime() > roomUntil { room = .zero }
    guard let base, base.running else { return }
    let next = buffer(frame), before = base.buffer
    guard next != before else { return }
    base.buffer = next
    base.stream.updateConfiguration(configuration(next, whole: whole(frame))) { [weak self] error in
      guard let self, error != nil else { return }
      // 没有更新成：退回原来的尺寸，下一次核对再试，不然会一直停在旧尺寸上。
      self.queue.async { base.buffer = before }
    }
  }

  /// 桌面对窗口本身的操作：改大小、最小化、还原、关闭。每次改大小都要回一条带着 `asked` 的样子，桌面等着它。
  func arrange(_ command: [String: Any]) {
    queue.async { [self] in
      guard !ended, let control else { return }
      let asked = number(command, "asked")
      guard Input.permitted, !Windows.locked else {
        block(Input.permitted ? "hidden" : "accessibility")
        return publish(frame.size, asked)
      }
      block(nil)
      switch command["action"] as? String {
      case "resize":
        guard state == "live" else { return publish(frame.size, asked) }
        let limit = Windows.screen(frame)
        room = CGSize(width: min(limit.width, Self.limit.width), height: min(limit.height, Self.limit.height))
        roomUntil = uptime() + 1000
        follow(frame)
        moved(nil)
        control.resize(CGSize(width: real(command, "width"), height: real(command, "height"))) { [weak self] size in
          self?.queue.async {
            guard let self, !self.ended else { return }
            self.quietUntil = uptime() + 300
            self.publish(size ?? self.frame.size, asked)
          }
        }
      case "minimize":
        letGo()
        control.minimize()
      case "restore": control.restore()
      case "close":
        letGo()
        control.close()
      default: break
      }
    }
  }

  /// 窗口的大小、按钮位置变了就告诉桌面。按钮每秒再看一次：同一个窗口可能中途换样子。
  private func watchShape() {
    guard uptime() > quietUntil else { return }
    let changed = (shape?["width"] as? Double, shape?["height"] as? Double) != (frame.width, frame.height)
    guard let control else { return changed ? publish(frame.size) : () }
    guard changed || uptime() - lookedAt > 1000 else { return }
    lookedAt = uptime()
    control.look { [weak self] look in
      self?.queue.async {
        guard let self, !self.ended, uptime() > self.quietUntil else { return }
        self.look = look ?? Look()
        self.publish(self.frame.size)
      }
    }
  }

  private func publish(_ size: CGSize, _ asked: Int? = nil) {
    let buttons = look.buttons.map { $0.map { [$0.minX, $0.minY, $0.width, $0.height] as Any } ?? NSNull() }
    var next: [String: Any] = [
      "event": "window", "session": session, "width": Double(size.width), "height": Double(size.height),
      "buttons": buttons, "resizable": look.resizable, "minimizable": look.minimizable, "radius": radius ?? NSNull(),
    ]
    guard asked != nil || !(shape?.isEqual(to: next) ?? false) else { return }
    shape = next as NSDictionary
    if let asked { next["asked"] = asked }
    output.json(next)
  }

  /// 输入光标的位置（点，从窗口左上角算）；桌面把输入法的候选框放到这里。
  private func moved(_ next: CGRect?) {
    if next == nil { carets.reset() }
    guard caret != next else { return }
    caret = next
    let place = next.map { [$0.minX, $0.minY, $0.width, $0.height] as Any } ?? NSNull()
    output.json(["event": "caret", "session": session, "caret": place])
  }

  /// 核对这个应用在屏幕上的其他窗口：弹出的菜单和面板并进画面；独立的窗口不进画面，正在操作时冒出来的要告诉桌面。
  private func watchSiblings() {
    let rows = Windows.shown(by: process)
    let plain = rows.filter { $0.layer == 0 && $0.id != id }
    others = others.filter { known in plain.contains { $0.id == known.key } }
    asked = asked.filter { known in plain.contains { $0.id == known.key } }
    for row in plain where others[row.id] == nil { classify(row) }
    let apart = Set(others.filter(\.value).keys), using = input?.using
    let panels = Set(others.filter { !$0.value }.keys)
    // 几个窗口叠在一起时，弹出的东西属于正在操作的那个。
    let mine = using == nil || using == id
    watchPopups(mine ? Windows.popups(rows, of: id, panels: panels, apart: using == id ? [] : apart) : [])

    let ids = Set(plain.map(\.id))
    if let present, using == id { fresh.formUnion(ids.subtracting(present)) }
    fresh.formIntersection(ids)
    present = ids
    let before = stack
    stack = rows.filter { $0.id == id || apart.contains($0.id) }.map(\.id)
    // 新开的窗口不一定在最前面：双击的第二下可能又把目标窗口提了上来。
    // 原来就有、又被应用提到最前面的也算；前面的窗口关掉后露出来的不算。
    let raised = before.first != stack.first && before.first.map(stack.contains) == true ? stack.first : nil
    guard using == id, let row = plain.first(where: { apart.contains($0.id) && (fresh.contains($0.id) || $0.id == raised) })
    else { return }
    fresh.remove(row.id)
    output.json([
      "event": "opened", "session": session, "window": Int(row.id), "x": Double(row.frame.minX - frame.minX),
      "y": Double(row.frame.minY - frame.minY), "width": Double(row.frame.width), "height": Double(row.frame.height),
    ])
  }

  /// 有关闭按钮的才是独立的窗口。只看时没有「辅助功能」授权可用，就按有没有标题判断。
  /// 辅助功能里一直没有、又这么小的，是系统替后台应用单独画的那三颗窗口按钮，不算。
  private func classify(_ row: Row) {
    guard let control, asked[row.id, default: 0] < 3 else {
      if !row.titled || row.frame.height >= Self.least { others[row.id] = row.titled }
      return
    }
    asked[row.id, default: 0] += 1
    control.standalone(row) { [weak self] answer in
      guard let answer else { return }
      self?.queue.async {
        guard let self, self.state == "live", self.others[row.id] == nil else { return }
        self.others[row.id] = answer
        self.watchSiblings()
      }
    }
  }

  /// 目标窗口弹出、换掉或收起菜单时，换一路对应的采集。
  private func watchPopups(_ next: [Pane]) {
    guard next != popups else { return }
    popups = next
    opening?.stream.stopCapture { _ in }
    opening = nil
    guard next.isEmpty else { return open(next) }
    overlay?.stream.stopCapture { _ in }
    overlay = nil
    guard latest != nil, let plain else { return }
    latest = plain
    dirty = true
  }

  /// 菜单在屏幕上看得见的部分；没有量到就当作整个窗口。
  private func body(_ pane: Pane) -> Body {
    guard let known = bodies[pane.id], known.size == pane.frame.size else { return Body(frame: pane.frame, radius: 0) }
    var body = known.body
    body.frame = body.frame.offsetBy(dx: pane.frame.minX, dy: pane.frame.minY)
    return body
  }

  private func open(_ next: [Pane]) {
    let scale = Windows.scale(frame)
    bodies = bodies.filter { known in next.contains { $0.id == known.key && $0.frame.size == known.value.size } }
    Windows.content { [weak self] content in
      guard let self, let content else { return }
      self.queue.async {
        let measured = DispatchGroup()
        for pane in next where self.bodies[pane.id] == nil {
          guard let window = content.windows.first(where: { $0.windowID == pane.id }) else { continue }
          measured.enter()
          Windows.body(window, pane.frame.size, scale: scale) { body in
            self.queue.async {
              if let body { self.bodies[pane.id] = (pane.frame.size, body) }
              measured.leave()
            }
          }
        }
        measured.notify(queue: self.queue) { self.open(next, content) }
      }
    }
  }

  /// 按「屏幕上只含这些窗口」采集，裁到窗口与菜单的范围；没有列进来的窗口即使盖在上面也不会出现。
  private func open(_ next: [Pane], _ content: SCShareableContent) {
    // 查窗口期间菜单可能已经变了；没查全就等下一次核对重来。
    guard !ended, state == "live", popups == next else { return }
    let frame = frame, bodies = next.map(body)
    let ids = Set(next.map(\.id) + [id])
    let windows = content.windows.filter { ids.contains($0.windowID) && $0.owningApplication?.processID == process }
    let area = bodies.reduce(frame) { $0.union($1.frame) }.integral
    let overlap = { (display: SCDisplay) in
      let part = display.frame.intersection(area)
      return part.isNull ? 0 : part.width * part.height
    }
    guard let display = content.displays.max(by: { overlap($0) < overlap($1) }) else { return }
    guard windows.count == ids.count else { return popups = [] }
    let visible = area.intersection(display.frame)
    let size = pixels(visible), buffer = Self.even(size)
    let configuration = configuration(buffer, whole: false)
    configuration.sourceRect = visible.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
    let filter = SCContentFilter(display: display, including: windows)
    let view = View(
      framing: Framing(
        offset: CGPoint(x: visible.minX - frame.minX, y: visible.minY - frame.minY), scale: size.width / visible.width),
      size: size, window: frame.size,
      panes: bodies.map { Body(frame: $0.frame.offsetBy(dx: -frame.minX, dy: -frame.minY), radius: $0.radius) })
    guard let scene = scene(filter, configuration, view, buffer) else { return }
    opening = scene
    run(scene) { [weak self] in if self?.opening === scene { self?.opening = nil } }
  }

  /// 桌面发来的一条输入。窗口不在屏幕上、锁屏或缺授权时丢弃并说明，不攒着补发。
  func operate(_ command: [String: Any]) {
    queue.async { [self] in
      guard !ended, let input else { return }
      let type = command["type"] as? String
      if type == "release" { return letGo() }
      guard Input.permitted else { return block("accessibility") }
      guard state == "live", !Windows.locked, case .visible(let frame) = Windows.state(id) else { return block("hidden") }
      block(nil)
      self.frame = frame
      let modifiers = number(command, "modifiers") ?? 0
      let window = Pane(id: id, frame: frame)
      let panes = popups.map { Pane(id: $0.id, frame: $0.frame, body: body($0).frame) } + [window]
      switch type {
      case "pointer":
        guard let point = locate(command), let button = CGMouseButton(rawValue: UInt32(number(command, "button") ?? 0))
        else { return }
        let action = command["action"] as? String ?? ""
        // 点到别处，光标多半也跟着走了；新位置等它闪一下就知道。
        if action == "down" { moved(nil) }
        input.pointer(action, button, point, panes, modifiers)
        // 点击多半会弹出或收起菜单，不等下一次定时核对。
        if action != "move" { queue.asyncAfter(deadline: .now() + .milliseconds(40)) { self.check() } }
      case "wheel":
        guard let point = locate(command) else { return }
        input.scroll(real(command, "dx"), real(command, "dy"), point, panes, modifiers)
      case "key":
        guard let code = number(command, "code") else { return }
        input.key(CGKeyCode(code), down: command["down"] as? Bool ?? false, window, modifiers)
      case "text": input.text(command["text"] as? String ?? "", window)
      default: break
      }
    }
  }

  /// 不再操作：立刻松开按键，稍后再让目标应用回到「不在用」。等这一下，是因为浏览器失焦往往正是本人切到了这个应用，
  /// 系统要过一会儿才报告新的前台应用；这期间又有输入就不还原。
  private func letGo() {
    guard let input else { return }
    input.release(id)
    let turn = input.turn
    queue.asyncAfter(deadline: .now() + .milliseconds(200)) { [id] in if input.turn == turn { input.disengage(id) } }
  }

  /// 进程就要退出，没有「稍后」了。
  func leave() {
    queue.sync {
      input?.release(id)
      input?.disengage(id)
    }
  }

  private func block(_ reason: String?) {
    guard blocked != reason else { return }
    blocked = reason
    output.json(["event": "input", "session": session, "blocked": reason ?? NSNull()])
  }

  /// 画面像素换成屏幕位置：按桌面点击时看到的那一帧取景，再加上窗口现在的位置。
  private func locate(_ command: [String: Any]) -> CGPoint? {
    let sequence = UInt32(truncatingIfNeeded: number(command, "frame") ?? 0)
    guard let framing = (framings.last { $0.from <= sequence } ?? framings.first)?.framing else { return nil }
    return CGPoint(
      x: frame.minX + framing.offset.x + real(command, "x") / framing.scale,
      y: frame.minY + framing.offset.y + real(command, "y") / framing.scale)
  }

  /// 画面停下后重编最后一份，补到清晰；连续变化时不会触发。
  private func settleDown() {
    guard let latest, !dirty, inFlight == 0, refinements < (sharp ? 2 : Self.refineAfter.count),
      uptime() - latest.since > Self.refineAfter[refinements]
    else { return }
    refinements += 1
    encode(latest, refine: true)
  }

  private func pump() {
    guard dirty, inFlight < Self.window, state == "live", let latest else { return }
    dirty = false
    refinements = 0
    sharp = false
    encode(latest, refine: false)
  }

  private func encode(_ picture: Picture, refine: Bool) {
    let image = picture.image
    let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
    if encoder?.width != width || encoder?.height != height { prepare(width, height) }
    guard let encoder else { return finish("unavailable") }
    let key = wantKey
    wantKey = false
    inFlight += 1
    encoder.encode(image, key: key, refine: refine) { [weak self] result in
      guard case .frame(let frame) = result else {
        self?.queue.async { self?.skipped(key: key, refine: refine, result) }
        return
      }
      self?.deliver(frame, picture)
      if refine { self?.queue.async { self?.sharpened(picture.at) } }
    }
  }

  /// 建编码器要一两百毫秒。启动采集前先建好，否则最初几帧都要排队等它。
  private func prepare(_ width: Int, _ height: Int) {
    encoder?.finish()
    encoder = Encoder(width: width, height: height)
    wantKey = true
  }

  /// 编码器回调：直接送出，不再排队；序号只在这里递增，回调本身是顺序的。
  private func deliver(_ frame: EncodedFrame, _ picture: Picture) {
    sequence += 1
    let sequence = sequence, view = picture.view
    queue.async { [self] in
      failing = nil
      if framings.last?.framing != view.framing { framings = framings.suffix(15) + [(sequence, view.framing)] }
    }
    // 取景变了就先说明，它对后面的每一帧都有效。
    if told != view {
      told = view
      output.json([
        "event": "scene", "session": session, "scale": view.framing.scale, "x": view.framing.offset.x,
        "y": view.framing.offset.y, "width": view.window.width, "height": view.window.height,
        "panes": view.panes.map { [$0.frame.minX, $0.frame.minY, $0.frame.width, $0.frame.height, $0.radius] },
      ])
    }
    var body = Data(capacity: frame.data.count + 21)
    body.append(littleEndian: session)
    body.append(littleEndian: sequence)
    body.append(frame.key ? 1 : 0)
    body.append(littleEndian: picture.at.bitPattern)
    body.append(littleEndian: UInt16(view.size.width))
    body.append(littleEndian: UInt16(view.size.height))
    body.append(frame.data)
    output.send(type: 1, body)
  }

  private func sharpened(_ at: Double) {
    if latest?.at == at { sharp = true }
  }

  /// 编码器没有产出：归还额度，由下一份画面或定时核对重试。
  /// 补清晰的那一帧丢了不重送，画面内容已经送到；但码控丢过它之后会接着丢掉约一半的画面，所以下一帧要从关键帧开始。
  private func skipped(key: Bool, refine: Bool, _ result: Encoded) {
    guard !ended else { return }
    inFlight = max(0, inFlight - 1)
    var broken = false
    if case .failed = result { broken = true }
    if key || refine || broken { wantKey = true }
    guard !refine || broken else { return }
    dirty = latest != nil
    let since = failing ?? uptime()
    if failing == nil { rebuilt = false }
    failing = since
    if uptime() - since > Self.giveUpAfter { return finish("unavailable") }
    guard !rebuilt, uptime() - since > Self.rebuildAfter else { return }
    rebuilt = true
    encoder?.finish()
    encoder = nil
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    let at = wallClock()
    let scene = [base, overlay, opening].first { $0?.stream === stream } ?? nil
    guard type == .screen, let scene, !ended,
      let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      info[.status] as? Int == SCFrameStatus.complete.rawValue, let image = sample.imageBuffer
    else { return }
    guard let view = scene === base ? Self.view(info, image, scene.view) : scene.view else { return }
    let picture = Picture(image: image, at: at, since: uptime(), view: view)
    if scene === base {
      let last = plain
      let same = last?.view == view && CVPixelBufferGetWidth(last!.image) == CVPixelBufferGetWidth(image)
        && CVPixelBufferGetHeight(last!.image) == CVPixelBufferGetHeight(image)
      if same, let last {
        switch compare(last.image, image) {
        case .none: return
        case .area(let area): if let area, overlay == nil { look(for: area, view.framing.scale) }
        }
      }
      plain = picture
    }
    if scene === opening {
      overlay?.stream.stopCapture { _ in }
      overlay = scene
      opening = nil
    }
    // 菜单开着时，窗口本身的那一路只留着备用。
    guard scene === (overlay ?? base) else { return }
    latest = picture
    dirty = true
    pump()
  }

  /// 正在操作时，从变化的范围里认输入光标。
  private func look(for area: CGRect, _ scale: CGFloat) {
    guard controllable, input?.using == id else { return }
    carets.see(CGRect(x: area.minX / scale, y: area.minY / scale, width: area.width / scale, height: area.height / scale))
    if let caret = carets.caret { moved(caret) }
  }

  /// 窗口在画面里实际占多大、每点多少像素，由系统随每一帧给出：窗口正在变大小时，只有它和画面对得上。
  /// 窗口刚变大、缓冲区还没跟上时，画面里只有它的一部分，这样的不用，等下一份。
  private static func view(_ info: [SCStreamFrameInfo: Any], _ image: CVPixelBuffer, _ known: View) -> View? {
    guard let rect = info[.contentRect] as? NSDictionary, let content = CGRect(dictionaryRepresentation: rect),
      let factor = info[.scaleFactor] as? CGFloat, let shrunk = info[.contentScale] as? CGFloat, factor > 0, shrunk > 0
    else { return known }
    let width = (content.width * factor).rounded(), height = (content.height * factor).rounded()
    guard width >= 2, height >= 2, width <= CGFloat(CVPixelBufferGetWidth(image)), height <= CGFloat(CVPixelBufferGetHeight(image))
    else { return nil }
    let window = CGSize(width: (content.width / shrunk).rounded(), height: (content.height / shrunk).rounded())
    return View(
      framing: Framing(offset: .zero, scale: width / window.width), size: CGSize(width: width, height: height), window: window)
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    let code = (error as NSError).code
    queue.async { [self] in
      if stream === opening?.stream { return opening = nil }
      if stream === overlay?.stream { overlay = nil }
      guard stream === base?.stream || code == SCStreamError.Code.userStopped.rawValue else { return popups = [] }
      halt()
      // 本人在 macOS 菜单栏里点了停止共享。
      if code == SCStreamError.Code.userStopped.rawValue { return finish("stopped") }
      // 窗口关闭或最小化也会让系统结束采集；交给定时核对判断，窗口还在就重新开始。
      if case .visible = Windows.state(id), state == "live", !Windows.locked { return finish("unavailable") }
      state = ""
    }
  }
}
