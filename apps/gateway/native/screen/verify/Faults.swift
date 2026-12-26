// 远程窗口的编码器故障（ADESK-US-220），只由 remote-window-faults.verify.mjs 编译进它的临时副本，不进安装包。
//   drop-new        每份新画面第一次编码都被码控丢掉，只有重送同一份才放行
//   broken-encoder  第一个编码器一直出错，换一个就好
//   always-failing  每个编码器都出错
//   drop-refine     补清晰的帧全部丢掉
import CoreVideo
import Foundation

enum Fault {
  private static let mode = ProcessInfo.processInfo.environment["FAULT"]
  private static let log = ProcessInfo.processInfo.environment["FAULT_LOG"].flatMap { fopen($0, "a") }
  private static var previous: CVPixelBuffer?
  /// 留着第一个编码器不释放，免得新的拿到同一个地址。
  private static var first: Encoder?

  static func next(_ encoder: Encoder, _ image: CVPixelBuffer, refine: Bool) -> Encoded? {
    let again = image === previous
    previous = image
    first = first ?? encoder
    if let log {
      fputs(refine ? "refine\n" : "frame\n", log)
      fflush(log)
    }
    switch mode {
    case "drop-new": return again ? nil : .dropped
    case "broken-encoder": return encoder === first ? .failed : nil
    case "always-failing": return .failed
    case "drop-refine": return refine ? .dropped : nil
    default: return nil
    }
  }
}
