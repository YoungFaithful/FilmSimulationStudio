// filmsimulationstudio-helper: long-running preview generator for macOS.
//
// Reads one job per line on stdin:   id \t maxPixels \t mode \t source \t destination
//   mode "e": use the preview embedded in the file when there is one (very fast for Fujifilm HIF/RAF)
//   mode "f": always decode the full image (maxPixels 0 = original size)
// Writes one line per job on stdout: id \t OK \t width \t height    or    id \t ERR \t message
//
// With --maps it is another program: maps and place names from Apple, see maps.swift. Only then, and only when asked, does it
// use the network. With --selftest it checks itself, without the network.
import Foundation
import ImageIO
import UniformTypeIdentifiers

let outLock = NSLock()
func reply(_ s: String) {
  outLock.lock()
  FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
  outLock.unlock()
}

func render(src: String, dst: String, maxPx: Int, mode: String) -> (Int, Int, String?) {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: src) as CFURL, nil) else {
    return (0, 0, "cannot open")
  }
  var opts: [CFString: Any] = [
    kCGImageSourceThumbnailMaxPixelSize: maxPx > 0 ? maxPx : 20000,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceShouldCacheImmediately: true,
  ]
  if mode == "f" {
    opts[kCGImageSourceCreateThumbnailFromImageAlways] = true
  } else {
    opts[kCGImageSourceCreateThumbnailFromImageIfAbsent] = true
  }
  guard var img = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else {
    return (0, 0, "cannot decode")
  }
  if mode == "e" && max(img.width, img.height) < maxPx {
    opts[kCGImageSourceCreateThumbnailFromImageAlways] = true
    img = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) ?? img
  }
  let tmp = dst + ".part"
  guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: tmp) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
    return (0, 0, "cannot write")
  }
  let quality = maxPx > 0 && maxPx <= 800 ? 0.8 : 0.87
  CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  if !CGImageDestinationFinalize(dest) { return (0, 0, "cannot encode") }
  do {
    if FileManager.default.fileExists(atPath: dst) { try FileManager.default.removeItem(atPath: dst) }
    try FileManager.default.moveItem(atPath: tmp, toPath: dst)
  } catch {
    return (0, 0, "cannot move")
  }
  return (img.width, img.height, nil)
}

if CommandLine.arguments.contains("--selftest") { exit(runSelftest() ? 0 : 1) }
if CommandLine.arguments.contains("--maps") { runMaps() }

let queue = DispatchQueue(label: "render", attributes: .concurrent)
let group = DispatchGroup()
while let line = readLine(strippingNewline: true) {
  let p = line.components(separatedBy: "\t")
  if p.count != 5 { continue }
  queue.async(group: group) {
    let (w, h, err) = autoreleasepool { render(src: p[3], dst: p[4], maxPx: Int(p[1]) ?? 0, mode: p[2]) }
    if let err = err { reply("\(p[0])\tERR\t\(err)") } else { reply("\(p[0])\tOK\t\(w)\t\(h)") }
  }
}
group.wait()
