import CoreVideo
import Foundation

/// 相邻两份画面的差别。
enum Change {
  /// 一个字节都不差：有的应用（例如微信）画面没变也一直整窗重画。
  case none
  /// 看得出变化的范围（画面像素）；差别小到看不出时为空。
  case area(CGRect?)
}

/// 比较两份同样大小的画面。只有亮度差超过这个值才算看得出，抗锯齿和渐变的细小差别不算。
private let visible = 12

func compare(_ old: CVPixelBuffer, _ new: CVPixelBuffer) -> Change {
  for image in [old, new] { CVPixelBufferLockBaseAddress(image, .readOnly) }
  defer { for image in [old, new] { CVPixelBufferUnlockBaseAddress(image, .readOnly) } }
  let plane = { (image: CVPixelBuffer, index: Int) -> (UnsafePointer<UInt8>, Int)? in
    CVPixelBufferGetBaseAddressOfPlane(image, index).map {
      (UnsafePointer($0.assumingMemoryBound(to: UInt8.self)), CVPixelBufferGetBytesPerRowOfPlane(image, index))
    }
  }
  guard let (a, strideA) = plane(old, 0), let (b, strideB) = plane(new, 0) else { return .area(nil) }
  let width = CVPixelBufferGetWidthOfPlane(new, 0), height = CVPixelBufferGetHeightOfPlane(new, 0)
  guard let first = (0..<height).first(where: { memcmp(a + $0 * strideA, b + $0 * strideB, width) != 0 }) else {
    // 亮度全同时再看颜色：只换了颜色也是变化。
    guard let (c, strideC) = plane(old, 1), let (d, strideD) = plane(new, 1) else { return .area(nil) }
    let rows = 0..<CVPixelBufferGetHeightOfPlane(new, 1)
    return rows.contains { memcmp(c + $0 * strideC, d + $0 * strideD, width) != 0 } ? .area(nil) : .none
  }
  var left = width, right = -1, top = height, bottom = -1
  for y in first..<height {
    let p = a + y * strideA, q = b + y * strideB
    guard memcmp(p, q, width) != 0 else { continue }
    var from = 0
    while from < width, abs(Int(p[from]) - Int(q[from])) <= visible { from += 1 }
    guard from < width else { continue }
    // 这一行里比已知范围更靠右的部分才需要看。
    var to = width - 1
    while to > max(right, from), abs(Int(p[to]) - Int(q[to])) <= visible { to -= 1 }
    (left, right, top, bottom) = (min(left, from), max(right, to), min(top, y), y)
  }
  guard right >= 0 else { return .area(nil) }
  return .area(CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1))
}

/// 从画面的变化里认出正在闪的输入光标（ADESK-US-220）。微信这类自己画界面的应用不向系统报告光标在哪里，
/// 但光标每半秒左右闪一次，这时整个画面只有一条细竖线在变。位置都按窗口里的点算。
struct CaretFinder {
  private(set) var caret: CGRect?

  mutating func reset() { caret = nil }

  /// `area` 是这份画面变化的范围。
  mutating func see(_ area: CGRect) {
    if area.width <= 4, area.height >= 8, area.height <= 60, area.height >= area.width * 3 { return caret = area }
    // 打字时光标往后走、删除时往回走，变化的范围正好从旧光标到新光标：先跟过去，下一次闪再校准。
    guard let last = caret, area.height <= last.height * 1.7, abs(area.midY - last.midY) <= last.height / 2 else { return }
    if abs(area.minX - last.minX) <= 2 {
      caret = last.offsetBy(dx: area.maxX - last.maxX, dy: 0)
    } else if abs(area.maxX - last.maxX) <= 2 {
      caret = last.offsetBy(dx: area.minX - last.minX, dy: 0)
    }
  }
}
