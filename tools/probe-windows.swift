import Cocoa
let opts = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] ?? []
print("窗口数", list.count)
for w in list {
    let layer = w[kCGWindowLayer as String] as? Int ?? -999
    let owner = w[kCGWindowOwnerName as String] as? String ?? "?"
    let name = w[kCGWindowName as String] as? String ?? ""
    if layer == 0, let b = w[kCGWindowBounds as String] as? [String: CGFloat] {
        let x = b["X"] ?? 0, y = b["Y"] ?? 0, ww = b["Width"] ?? 0, hh = b["Height"] ?? 0
        if ww > 200 && hh > 120 {
            print(String(format: "L%d [%@] %@  x=%.0f y=%.0f w=%.0f h=%.0f", layer, owner, name, x, y, ww, hh))
        }
    }
}
