import Cocoa
import ApplicationServices
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers
import Speech
import AVFoundation
import ScreenCaptureKit
import Vision
import Foundation
import Carbon
import SQLite3

let CU_VERSION = "2.2.2"

func emit(_ obj: Any) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let s = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

struct Args {
    var flags: Set<String> = []
    var values: [String: String] = [:]
    var rest: [String] = []

    init(_ argv: [String]) {
        var i = 0
        while i < argv.count {
            let a = argv[i]
            if a.hasPrefix("--"), let eq = a.firstIndex(of: "=") {
                let key = String(a[a.index(a.startIndex, offsetBy: 2)..<eq])
                values[key] = String(a[a.index(after: eq)...])
                i += 1
            } else if a.hasPrefix("--") {
                let key = String(a.dropFirst(2))
                if i + 1 < argv.count && !argv[i + 1].hasPrefix("--") {
                    values[key] = argv[i + 1]
                    i += 2
                } else {
                    flags.insert(key)
                    i += 1
                }
            } else {
                rest.append(a)
                i += 1
            }
        }
    }

    func str(_ k: String) -> String? { values[k] }
    func int(_ k: String) -> Int? { values[k].flatMap { Int($0) } }
    func dbl(_ k: String) -> Double? { values[k].flatMap { Double($0) } }
    func bool(_ k: String) -> Bool { flags.contains(k) || values[k] == "true" || values[k] == "1" }
    func list(_ k: String) -> [String] {
        guard let v = values[k], !v.isEmpty else { return [] }
        return v.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
}

// MARK: - Screens

func primaryScreen() -> NSScreen? {
    return NSScreen.screens.first { $0.frame.origin == .zero } ?? NSScreen.screens.first
}

func primaryHeight() -> CGFloat {
    return primaryScreen()?.frame.height ?? 0
}

func screenInfos() -> [[String: Any]] {
    let mainH = primaryHeight()
    let primary = primaryScreen()
    var out: [[String: Any]] = []
    for (i, s) in NSScreen.screens.enumerated() {
        let f = s.frame
        let topY = mainH - (f.origin.y + f.height)
        out.append([
            "index": i,
            "x": Double(f.origin.x),
            "y": Double(topY),
            "width": Double(f.width),
            "height": Double(f.height),
            "scale": Double(s.backingScaleFactor),
            "main": s === primary,
            "name": s.localizedName,
        ])
    }
    return out
}

// MARK: - Apps

func appDict(_ app: NSRunningApplication) -> [String: Any] {
    return [
        "name": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "",
        "pid": Int(app.processIdentifier),
        "active": app.isActive,
        "hidden": app.isHidden,
    ]
}

func frontmostApp() -> NSRunningApplication? {
    return NSWorkspace.shared.frontmostApplication
}

func frontmostDict() -> [String: Any] {
    if let app = frontmostApp() { return appDict(app) }
    return ["name": "", "bundleId": "", "pid": 0]
}

func isScreenLocked() -> Bool {
    if let d = CGSessionCopyCurrentDictionary() as? [String: Any],
       let locked = d["CGSSessionScreenIsLocked"] as? Bool, locked {
        return true
    }
    if NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier == "com.apple.ScreenSaver.Engine" }) {
        return true
    }
    if let app = frontmostApp(), app.bundleIdentifier == "com.apple.loginwindow" {
        return true
    }
    return false
}

func requireUnlocked() {
    if isScreenLocked() {
        fail("The screen is locked or the screen saver is active, so the Mac refuses screenshots and input. Ask the user to unlock the Mac, then try again.")
    }
}

func spotlightAppPath(_ name: String) -> String? {
    let safe = name.replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "\"", with: "")
    let q = "kMDItemDisplayName == '\(safe)'c && kMDItemContentType == 'com.apple.application-bundle'c"
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/mdfind")
    p.arguments = [q]
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = Pipe()
    do { try p.run() } catch { return nil }
    p.waitUntilExit()
    guard let s = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) else { return nil }
    for line in s.split(separator: "\n") {
        let path = String(line).trimmingCharacters(in: .whitespaces)
        if path.hasSuffix(".app"), FileManager.default.fileExists(atPath: path) { return path }
    }
    return nil
}

func findInstalledAppPath(_ name: String) -> String? {
    let low = name.lowercased()
    let fm = FileManager.default
    let roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
    var partial: String? = nil
    for root in roots {
        guard let items = try? fm.contentsOfDirectory(atPath: root) else { continue }
        for it in items where it.hasSuffix(".app") {
            let full = root + "/" + it
            let base = String(it.dropLast(4)).lowercased()
            let disp = fm.displayName(atPath: full).lowercased()
            if base == low || disp == low { return full }
            if partial == nil && (base.contains(low) || disp.contains(low)) { partial = full }
        }
    }
    return partial
}

func runningApps() -> [NSRunningApplication] {
    return NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
}

func findRunningApp(_ args: Args) -> NSRunningApplication? {
    let running = runningApps()
    if let pid = args.int("pid") {
        if let hit = running.first(where: { Int($0.processIdentifier) == pid }) { return hit }
        return NSRunningApplication(processIdentifier: pid_t(pid))
    }
    if let b = args.str("bundle") ?? args.str("bundle-id") {
        if let hit = running.first(where: { ($0.bundleIdentifier ?? "").lowercased() == b.lowercased() }) { return hit }
    }
    guard let name = args.str("app") ?? args.str("name") else { return nil }
    let low = name.lowercased()
    if let hit = running.first(where: { ($0.localizedName ?? "").lowercased() == low }) { return hit }
    if let hit = running.first(where: { ($0.localizedName ?? "").lowercased().contains(low) }) { return hit }
    if let hit = running.first(where: { ($0.bundleIdentifier ?? "").lowercased() == low }) { return hit }
    if let hit = running.first(where: { ($0.bundleIdentifier ?? "").lowercased().contains(low) }) { return hit }
    return nil
}

func installedApps() -> [String] {
    var names = Set<String>()
    let fm = FileManager.default
    let roots = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
    for root in roots {
        guard let items = try? fm.contentsOfDirectory(atPath: root) else { continue }
        for it in items where it.hasSuffix(".app") {
            names.insert(fm.displayName(atPath: root + "/" + it))
        }
    }
    return names.sorted()
}

// MARK: - Windows

func windowInfos(all: Bool, appFilter: String? = nil, pidFilter: Int? = nil, limit: Int = 200) -> [[String: Any]] {
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    let raw = (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []
    var out: [[String: Any]] = []
    let f = appFilter?.lowercased() ?? ""
    for w in raw {
        let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
        let alpha = (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1.0
        let wid = (w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0
        let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0
        let app = w[kCGWindowOwnerName as String] as? String ?? ""
        let title = w[kCGWindowName as String] as? String ?? ""
        var x = 0.0, y = 0.0, ww = 0.0, hh = 0.0
        if let b = w[kCGWindowBounds as String] as? [String: Any] {
            x = (b["X"] as? NSNumber)?.doubleValue ?? 0
            y = (b["Y"] as? NSNumber)?.doubleValue ?? 0
            ww = (b["Width"] as? NSNumber)?.doubleValue ?? 0
            hh = (b["Height"] as? NSNumber)?.doubleValue ?? 0
        }
        if !all {
            if layer != 0 { continue }
            if ww < 60 || hh < 40 { continue }
            if alpha < 0.05 { continue }
        }
        if !f.isEmpty && !app.lowercased().contains(f) { continue }
        if let pf = pidFilter, pf != 0, pid != pf { continue }
        out.append([
            "id": wid, "pid": pid, "app": app, "title": title,
            "x": x, "y": y, "width": ww, "height": hh,
            "layer": layer, "alpha": alpha,
        ])
        if out.count >= limit { break }
    }
    return out
}

// MARK: - Mouse / keyboard

func modFlags(_ s: String?) -> CGEventFlags {
    var f: CGEventFlags = []
    for raw in (s ?? "").lowercased().split(separator: ",") {
        switch raw.trimmingCharacters(in: .whitespaces) {
        case "cmd", "command", "meta": f.insert(.maskCommand)
        case "shift": f.insert(.maskShift)
        case "option", "opt", "alt": f.insert(.maskAlternate)
        case "ctrl", "control": f.insert(.maskControl)
        case "fn": f.insert(.maskSecondaryFn)
        case "caps", "capslock": f.insert(.maskAlphaShift)
        default: break
        }
    }
    return f
}

let KEYCODES: [String: Int] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "equal": 24, "9": 25,
    "7": 26, "-": 27, "minus": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
    "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "quote": 39,
    "k": 40, ";": 41, "semicolon": 41, "\\": 42, "backslash": 42, ",": 43, "comma": 43,
    "/": 44, "slash": 44, "n": 45, "m": 46, ".": 47, "period": 47, "tab": 48, "space": 49,
    "`": 50, "backtick": 50, "backspace": 51, "delete": 51, "escape": 53, "esc": 53,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111, "f13": 105, "f14": 107, "f15": 113,
    "f16": 106, "f17": 64, "f18": 79, "f19": 80, "f20": 90,
    "forwarddelete": 117, "del": 117, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
    "help": 114, "clear": 71,
]

func parseCombo(_ combo: String) -> (Int, CGEventFlags)? {
    let trimmed = combo.trimmingCharacters(in: .whitespaces).lowercased()
    if trimmed == "+" { return (24, [.maskShift]) }
    let parts = combo.lowercased().split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    guard let key = parts.last else { return nil }
    var flags: CGEventFlags = []
    for m in parts.dropLast() {
        switch m {
        case "cmd", "command", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option", "opt", "alt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: break
        }
    }
    if key == "plus" { flags.insert(.maskShift); return (24, flags) }
    if let code = KEYCODES[key] { return (code, flags) }
    if key.count == 1, let code = KEYCODES[key] { return (code, flags) }
    return nil
}

func postKeyEvent(code: Int, flags: CGEventFlags, down: Bool) {
    let src = CGEventSource(stateID: .hidSystemState)
    if let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: down) {
        e.flags = flags
        e.post(tap: .cghidEventTap)
    }
}

func pressCombo(_ combo: String, repeatCount: Int = 1) {
    guard let (code, flags) = parseCombo(combo) else { fail("unknown key combo: \(combo)") }
    for i in 0..<max(1, repeatCount) {
        postKeyEvent(code: code, flags: flags, down: true)
        usleep(18_000)
        postKeyEvent(code: code, flags: flags, down: false)
        if i + 1 < repeatCount { usleep(35_000) }
    }
}

func currentMouse() -> CGPoint {
    return CGEvent(source: nil)?.location ?? .zero
}

func postMouse(_ type: CGEventType, at p: CGPoint, button: CGMouseButton, clickState: Int64 = 0, flags: CGEventFlags = []) {
    let src = CGEventSource(stateID: .hidSystemState)
    guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
    if clickState > 0 { e.setIntegerValueField(.mouseEventClickState, value: clickState) }
    e.flags = flags
    e.post(tap: .cghidEventTap)
}

func moveSmooth(to target: CGPoint, durationMs: Int, button: CGMouseButton = .left, drag: Bool = false, flags: CGEventFlags = []) {
    let start = currentMouse()
    let dur = max(0, durationMs)
    let steps = dur <= 0 ? 1 : max(2, min(60, dur / 10))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t)
        let type: CGEventType
        if drag {
            switch button {
            case .right: type = .rightMouseDragged
            case .center: type = .otherMouseDragged
            default: type = .leftMouseDragged
            }
        } else {
            type = .mouseMoved
        }
        postMouse(type, at: p, button: button, flags: flags)
        if dur > 0 { usleep(useconds_t(max(2, dur / steps) * 1000)) }
    }
    if steps == 1 && dur == 0 {
        // already posted a single move
    }
}

func mouseButtonInfo(_ name: String) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
    switch name.lowercased() {
    case "right": return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case "middle", "center": return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default: return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
}

func cmdClick(_ a: Args) {
    requireUnlocked()
    guard let x = a.dbl("x"), let y = a.dbl("y") else { fail("click requires --x and --y (global screen points)") }
    let target = CGPoint(x: x, y: y)
    let btn = mouseButtonInfo(a.str("button") ?? "left")
    let count = max(1, min(3, a.int("count") ?? 1))
    let flags = modFlags(a.str("mods"))
    let dur = a.int("duration") ?? 80
    moveSmooth(to: target, durationMs: dur)
    usleep(30_000)
    for i in 1...count {
        postMouse(btn.1, at: target, button: btn.0, clickState: Int64(i), flags: flags)
        usleep(28_000)
        postMouse(btn.2, at: target, button: btn.0, clickState: Int64(i), flags: flags)
        if i < count { usleep(70_000) }
    }
    emit(["ok": true, "x": Double(target.x), "y": Double(target.y), "button": a.str("button") ?? "left", "count": count])
}

func cmdMove(_ a: Args) {
    requireUnlocked()
    guard let x = a.dbl("x"), let y = a.dbl("y") else { fail("move requires --x and --y (global screen points)") }
    let target = CGPoint(x: x, y: y)
    moveSmooth(to: target, durationMs: a.int("duration") ?? 80)
    emit(["ok": true, "x": Double(target.x), "y": Double(target.y)])
}

func cmdDrag(_ a: Args) {
    requireUnlocked()
    guard let x1 = a.dbl("x1"), let y1 = a.dbl("y1"), let x2 = a.dbl("x2"), let y2 = a.dbl("y2") else {
        fail("drag requires --x1 --y1 --x2 --y2 (global screen points)")
    }
    let p1 = CGPoint(x: x1, y: y1)
    let p2 = CGPoint(x: x2, y: y2)
    let btn = mouseButtonInfo(a.str("button") ?? "left")
    let flags = modFlags(a.str("mods"))
    let dur = max(60, a.int("duration") ?? 600)
    moveSmooth(to: p1, durationMs: 80)
    usleep(50_000)
    postMouse(btn.1, at: p1, button: btn.0, clickState: 1, flags: flags)
    usleep(90_000)
    let steps = max(4, min(80, dur / 12))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t)
        postMouse(btn.3, at: p, button: btn.0, flags: flags)
        usleep(useconds_t(max(2, dur / steps) * 1000))
    }
    usleep(60_000)
    postMouse(btn.2, at: p2, button: btn.0, clickState: 1, flags: flags)
    emit(["ok": true, "from": [Double(p1.x), Double(p1.y)], "to": [Double(p2.x), Double(p2.y)]])
}

func cmdScroll(_ a: Args) {
    requireUnlocked()
    if let x = a.dbl("x"), let y = a.dbl("y") {
        let p = CGPoint(x: x, y: y)
        postMouse(.mouseMoved, at: p, button: .left)
        usleep(25_000)
    }
    let amount = a.int("amount") ?? 0
    let hamount = a.int("hamount") ?? 0
    if amount == 0 && hamount == 0 { fail("scroll requires --amount and/or --hamount") }
    let src = CGEventSource(stateID: .hidSystemState)
    var remV = amount
    var remH = hamount
    let chunk = 3
    while remV != 0 || remH != 0 {
        let sv = remV == 0 ? 0 : (remV > 0 ? min(chunk, remV) : max(-chunk, remV))
        let sh = remH == 0 ? 0 : (remH > 0 ? min(chunk, remH) : max(-chunk, remH))
        let count = sh != 0 ? 2 : 1
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: UInt32(count), wheel1: Int32(sv), wheel2: Int32(sh), wheel3: 0) {
            if let x = a.dbl("x"), let y = a.dbl("y") {
                e.location = CGPoint(x: x, y: y)
            }
            e.post(tap: .cghidEventTap)
        }
        remV -= sv
        remH -= sh
        usleep(14_000)
    }
    emit(["ok": true, "amount": amount, "hamount": hamount])
}

func typeUnicode(_ text: String, delayMs: Int) {
    let src = CGEventSource(stateID: .hidSystemState)
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let chunk = Array(units[i..<min(i + 16, units.count)])
        if let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true) {
            chunk.withUnsafeBufferPointer { buf in
                down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buf.baseAddress!)
            }
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) {
            chunk.withUnsafeBufferPointer { buf in
                up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: buf.baseAddress!)
            }
            up.post(tap: .cghidEventTap)
        }
        usleep(useconds_t(max(1, delayMs) * 1000))
        i += chunk.count
    }
}

func pasteText(_ text: String) -> Bool {
    let pb = NSPasteboard.general
    let old = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(text, forType: .string)
    usleep(140_000)
    pressCombo("cmd+v")
    usleep(500_000)
    if let old = old {
        pb.clearContents()
        pb.setString(old, forType: .string)
    } else {
        pb.clearContents()
    }
    return true
}

func cmdType(_ a: Args) {
    requireUnlocked()
    guard let text = a.str("text") else { fail("type requires --text") }
    let method = (a.str("method") ?? "auto").lowercased()
    let delay = max(1, a.int("delay-ms") ?? 8)
    var used = method
    if method == "auto" {
        let hasNonASCII = text.unicodeScalars.contains { $0.value > 127 }
        used = (text.count > 60 || text.contains("\n") || hasNonASCII) ? "paste" : "unicode"
    }
    if used == "paste" {
        _ = pasteText(text)
    } else {
        typeUnicode(text, delayMs: delay)
    }
    emit(["ok": true, "method_used": used, "characters": text.count])
}

func cmdKey(_ a: Args) {
    requireUnlocked()
    guard let combo = a.str("combo") ?? a.str("keys") else { fail("key requires --combo") }
    let n = max(1, min(100, a.int("repeat") ?? 1))
    pressCombo(combo, repeatCount: n)
    emit(["ok": true, "combo": combo, "repeat": n])
}

// MARK: - Clipboard

func cmdClipboardGet() {
    let s = NSPasteboard.general.string(forType: .string) ?? ""
    emit(["ok": true, "text": s])
}

func cmdClipboardSet(_ a: Args) {
    guard let text = a.str("text") else { fail("clipboard-set requires --text") }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(text, forType: .string)
    emit(["ok": true, "characters": text.count])
}

// MARK: - Accessibility

func axAttr(_ el: AXUIElement, _ attr: String) -> AnyObject? {
    var v: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &v)
    return err == .success ? v : nil
}

func axString(_ v: AnyObject?) -> String? {
    guard let v = v else { return nil }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}

func axPoint(_ v: AnyObject?) -> CGPoint? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    if AXValueGetValue(v as! AXValue, .cgPoint, &p) { return p }
    return nil
}

func axSize(_ v: AnyObject?) -> CGSize? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    if AXValueGetValue(v as! AXValue, .cgSize, &s) { return s }
    return nil
}

func axWalk(pid: pid_t, maxNodes: Int, maxDepth: Int) -> (nodes: [[String: Any]], lines: [String], truncated: Bool) {
    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appEl, 0.6)
    var nodes: [[String: Any]] = []
    var lines: [String] = []
    var truncated = false

    func walk(_ el: AXUIElement, _ depth: Int) {
        if nodes.count >= maxNodes { truncated = true; return }
        if depth > maxDepth { truncated = true; return }
        let role = axString(axAttr(el, kAXRoleAttribute)) ?? ""
        let subrole = axString(axAttr(el, kAXSubroleAttribute)) ?? ""
        let title = axString(axAttr(el, kAXTitleAttribute)) ?? ""
        var value = axString(axAttr(el, kAXValueAttribute)) ?? ""
        let desc = axString(axAttr(el, kAXDescriptionAttribute)) ?? ""
        let placeholder = axString(axAttr(el, kAXPlaceholderValueAttribute)) ?? ""
        let identifier = axString(axAttr(el, kAXIdentifierAttribute)) ?? ""
        if value.count > 300 { value = String(value.prefix(300)) + "\u{2026}" }
        let pos = axPoint(axAttr(el, kAXPositionAttribute))
        let size = axSize(axAttr(el, kAXSizeAttribute))
        var node: [String: Any] = ["role": role]
        if !subrole.isEmpty { node["subrole"] = subrole }
        if !title.isEmpty { node["title"] = title }
        if !value.isEmpty { node["value"] = value }
        if !desc.isEmpty { node["description"] = desc }
        if !placeholder.isEmpty { node["placeholder"] = placeholder }
        if !identifier.isEmpty { node["identifier"] = identifier }
        if let p = pos { node["x"] = Double(p.x); node["y"] = Double(p.y) }
        if let s = size { node["w"] = Double(s.width); node["h"] = Double(s.height) }
        if let en = axAttr(el, kAXEnabledAttribute) as? Bool { node["enabled"] = en }
        if let fo = axAttr(el, kAXFocusedAttribute) as? Bool, fo { node["focused"] = true }
        nodes.append(node)

        let bits = [title, value, desc, placeholder].filter { !$0.isEmpty }
        if !bits.isEmpty && role != "AXGroup" && role != "AXWindow" && role != "AXScrollArea" {
            var line = "\(role): " + bits.joined(separator: " | ")
            if let p = pos, let s = size {
                line += "  [\(Int(p.x)),\(Int(p.y)) \(Int(s.width))x\(Int(s.height))]"
            }
            lines.append(line)
        }

        let children = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] ?? []
        for c in children {
            walk(c, depth + 1)
            if nodes.count >= maxNodes { break }
        }
    }

    if let windows = axAttr(appEl, kAXWindowsAttribute) as? [AXUIElement], !windows.isEmpty {
        for w in windows {
            walk(w, 0)
            if nodes.count >= maxNodes { break }
        }
    } else {
        walk(appEl, 0)
    }
    return (nodes, lines, truncated)
}

func cmdAX(_ a: Args) {
    let explicitTarget = a.str("app") != nil || a.int("pid") != nil || a.str("bundle") != nil
    let target = explicitTarget ? findRunningApp(a) : frontmostApp()
    guard let app = target else {
        fail("app not running or not found; pass --app NAME or --pid N (frontmost: \(frontmostDict()["name"] ?? ""))")
    }
    let pid = app.processIdentifier
    let maxNodes = max(10, min(3000, a.int("max-nodes") ?? 600))
    let maxDepth = max(1, min(30, a.int("max-depth") ?? 12))
    let res = axWalk(pid: pid, maxNodes: maxNodes, maxDepth: maxDepth)
    var seen = Set<String>()
    let uniqueLines = res.lines.filter { seen.insert($0).inserted }
    var out: [String: Any] = [
        "ok": true,
        "app": appDict(app),
        "node_count": res.nodes.count,
        "truncated": res.truncated,
        "text_lines": Array(uniqueLines.prefix(500)),
    ]
    if !a.bool("text-only") {
        out["nodes"] = res.nodes
    }
    emit(out)
}

// MARK: - Shot

func loadCGImage(_ path: String) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
}

func resizeImage(_ img: CGImage, width: Int, height: Int) -> CGImage? {
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    ctx.interpolationQuality = .high
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: width, height: height))
    return ctx.makeImage()
}

func drawGrid(_ img: CGImage, step: Int = 100) -> CGImage? {
    let W = img.width
    let H = img.height
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
    let ch = CGFloat(H)
    ctx.setStrokeColor(CGColor(red: 1, green: 0.2, blue: 0.2, alpha: 0.35))
    ctx.setLineWidth(1)
    let font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: NSColor.white,
    ]
    func label(_ text: String, at topLeft: CGPoint) {
        let attr = NSAttributedString(string: text, attributes: attrs)
        let line = CTLineCreateWithAttributedString(attr)
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        let tw = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        let th = ascent + descent
        let box = CGRect(x: topLeft.x - 2, y: ch - topLeft.y - th - 4, width: tw + 4, height: th + 4)
        ctx.setFillColor(CGColor(red: 0.06, green: 0.06, blue: 0.08, alpha: 0.78))
        ctx.fill(box)
        ctx.textPosition = CGPoint(x: topLeft.x, y: ch - topLeft.y - ascent - 2)
        CTLineDraw(line, ctx)
    }
    var x = step
    while x < W {
        let px = CGFloat(x) + 0.5
        ctx.move(to: CGPoint(x: px, y: 0))
        ctx.addLine(to: CGPoint(x: px, y: ch))
        ctx.strokePath()
        x += step
    }
    var y = step
    while y < H {
        let py = ch - CGFloat(y) - 0.5
        ctx.move(to: CGPoint(x: 0, y: py))
        ctx.addLine(to: CGPoint(x: CGFloat(W), y: py))
        ctx.strokePath()
        y += step
    }
    x = step
    while x < W {
        label("\(x)", at: CGPoint(x: CGFloat(x) + 3, y: 4))
        x += step
    }
    y = step
    while y < H {
        label("\(y)", at: CGPoint(x: 4, y: CGFloat(y) + 3))
        y += step
    }
    return ctx.makeImage()
}

func cmdShot(_ a: Args) {
    requireUnlocked()
    guard let outPath = a.str("out") else { fail("shot requires --out <jpg path>") }
    let maxSide = max(200, a.int("max-side") ?? 1400)
    let quality = max(0.2, min(0.95, a.dbl("quality") ?? 0.82))
    let rawPath = outPath + ".raw.png"
    try? FileManager.default.removeItem(atPath: rawPath)

    var rect = CGRect.zero
    var winMeta: [String: Any]? = nil
    var captureWindowID: Int? = nil
    var label = "desktop"

    if let wid = a.int("window") {
        let infos = windowInfos(all: true, limit: 500)
        if let hit = infos.first(where: { ($0["id"] as? Int) == wid }) ?? windowInfoById(wid) {
            rect = CGRect(x: hit["x"] as? Double ?? 0, y: hit["y"] as? Double ?? 0, width: hit["width"] as? Double ?? 0, height: hit["height"] as? Double ?? 0)
            winMeta = hit
            captureWindowID = wid
            label = "window"
        } else {
            fail("window id \(wid) not found")
        }
    } else if let appName = a.str("app") ?? a.str("pid") {
        guard let app = findRunningApp(a) else { fail("app not found: \(appName)") }
        let pid = Int(app.processIdentifier)
        let wins = windowInfos(all: false, pidFilter: pid)
        guard let w = wins.first, let wid = w["id"] as? Int else { fail("no visible window for app \(appName)") }
        rect = CGRect(x: w["x"] as? Double ?? 0, y: w["y"] as? Double ?? 0, width: w["width"] as? Double ?? 0, height: w["height"] as? Double ?? 0)
        winMeta = w
        captureWindowID = wid
        label = "window"
    } else if let region = a.str("region") {
        let parts = region.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard parts.count == 4, parts[2] > 0, parts[3] > 0 else { fail("region must be x,y,w,h in screen points") }
        rect = CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
        label = "region"
    } else {
        let idx = a.int("screen") ?? -1
        let screens = screenInfos()
        var chosen: [String: Any]? = nil
        if idx >= 0, idx < screens.count { chosen = screens[idx] }
        if chosen == nil { chosen = screens.first(where: { ($0["main"] as? Bool) == true }) ?? screens.first }
        guard let s = chosen else { fail("no screen available") }
        rect = CGRect(x: s["x"] as? Double ?? 0, y: s["y"] as? Double ?? 0, width: s["width"] as? Double ?? 0, height: s["height"] as? Double ?? 0)
        label = "desktop"
    }
    if rect.width < 1 || rect.height < 1 { fail("capture region is empty") }

    // Capture raw PNG with screencapture
    var scArgs = ["-x"]
    if let wid = captureWindowID {
        scArgs += ["-o", "-l", String(wid)]
    } else {
        scArgs += ["-R", "\(Int(rect.origin.x.rounded())),\(Int(rect.origin.y.rounded())),\(Int(rect.size.width.rounded())),\(Int(rect.size.height.rounded()))"]
    }
    scArgs += ["-t", "png", rawPath]
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = scArgs
    let errPipe = Pipe()
    p.standardError = errPipe
    do { try p.run() } catch { fail("failed to launch screencapture: \(error)") }
    p.waitUntilExit()
    guard p.terminationStatus == 0, let raw = loadCGImage(rawPath) else {
        let e = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        try? FileManager.default.removeItem(atPath: rawPath)
        fail("screencapture failed (status \(p.terminationStatus)): \(e.trimmingCharacters(in: .whitespacesAndNewlines))")
    }
    defer { try? FileManager.default.removeItem(atPath: rawPath) }

    let rawW = raw.width, rawH = raw.height
    let factor = min(1.0, Double(maxSide) / Double(max(rawW, rawH)))
    let finalW = max(1, Int((Double(rawW) * factor).rounded()))
    let finalH = max(1, Int((Double(rawH) * factor).rounded()))
    var img: CGImage? = raw
    if finalW != rawW || finalH != rawH {
        img = resizeImage(raw, width: finalW, height: finalH)
    }
    if a.bool("grid"), let base = img, let gridImg = drawGrid(base) {
        img = gridImg
    }
    guard let finalImg = img else { fail("image processing failed") }

    let outURL = URL(fileURLWithPath: outPath)
    guard let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
        fail("cannot create output image at \(outPath)")
    }
    CGImageDestinationAddImage(dest, finalImg, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { fail("failed to write JPEG") }

    let cursor = currentMouse()
    var meta: [String: Any] = [
        "ok": true,
        "kind": label,
        "path": outPath,
        "image_width": finalImg.width,
        "image_height": finalImg.height,
        "raw_width": rawW,
        "raw_height": rawH,
        "origin_x": Double(rect.origin.x),
        "origin_y": Double(rect.origin.y),
        "width_pt": Double(rect.size.width),
        "height_pt": Double(rect.size.height),
        "px_per_pt_x": Double(finalImg.width) / Double(rect.size.width),
        "px_per_pt_y": Double(finalImg.height) / Double(rect.size.height),
        "grid": a.bool("grid"),
        "cursor_pt": [Double(cursor.x), Double(cursor.y)],
        "frontmost": frontmostDict(),
        "screens": screenInfos(),
    ]
    if let w = winMeta { meta["window"] = w }
    emit(meta)
}

func windowInfoById(_ wid: Int) -> [String: Any]? {
    let raw = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(wid)) as? [[String: Any]]) ?? []
    guard let w = raw.first else { return nil }
    let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0
    let app = w[kCGWindowOwnerName as String] as? String ?? ""
    let title = w[kCGWindowName as String] as? String ?? ""
    var x = 0.0, y = 0.0, ww = 0.0, hh = 0.0
    if let b = w[kCGWindowBounds as String] as? [String: Any] {
        x = (b["X"] as? NSNumber)?.doubleValue ?? 0
        y = (b["Y"] as? NSNumber)?.doubleValue ?? 0
        ww = (b["Width"] as? NSNumber)?.doubleValue ?? 0
        hh = (b["Height"] as? NSNumber)?.doubleValue ?? 0
    }
    return ["id": wid, "pid": pid, "app": app, "title": title, "x": x, "y": y, "width": ww, "height": hh, "layer": 0, "alpha": 1.0]
}

// MARK: - Chat overlay

struct ChatEntry {
    let key: String
    let role: String
    let text: String
}

final class ChatStore {
    static let shared = ChatStore()
    var entries: [ChatEntry] = []
    var currentPath: String = ""
    var offset: UInt64 = 0
}

func chatCacheDir() -> String {
    let base = NSHomeDirectory() + "/Library/Caches/mcode-skydive-cu"
    try? FileManager.default.createDirectory(atPath: base, withIntermediateDirectories: true)
    return base
}

func chatPidPath() -> String { chatCacheDir() + "/chat.pid" }

func chatFollowFilePath() -> String { chatCacheDir() + "/chat.follow" }

/// The user-picked session transcript path; nil means "follow the newest session".
func chatManualFollowPath() -> String? {
    guard let s = try? String(contentsOfFile: chatFollowFilePath(), encoding: .utf8) else { return nil }
    let p = s.trimmingCharacters(in: .whitespacesAndNewlines)
    if p.isEmpty { return nil }
    if FileManager.default.fileExists(atPath: p) { return p }
    try? FileManager.default.removeItem(atPath: chatFollowFilePath())
    return nil
}

func chatSetManualFollowPath(_ path: String?) {
    let f = chatFollowFilePath()
    if let path = path, !path.isEmpty {
        try? path.write(toFile: f, atomically: true, encoding: .utf8)
    } else {
        try? FileManager.default.removeItem(atPath: f)
    }
}

func chatTargetMessagesPath() -> String? {
    if let manual = chatManualFollowPath() { return manual }
    return newestSessionMessagesPath()
}

struct ChatSessionOption {
    let sessionId: String
    let title: String
    let path: String
    let updatedMs: Double
}

/// Lists MiniMax Code sessions that actually invoked skydive-cu tools.
/// Reads the local runtime state database read-only; plain mentions of "skydive" in chat text are ignored.
enum ChatSessionScanner {
    static func text(_ stmt: OpaquePointer?, _ col: Int32) -> String {
        guard let c = sqlite3_column_text(stmt, col) else { return "" }
        return String(cString: c)
    }

    static func scan() -> [ChatSessionOption] {
        let dbPath = NSHomeDirectory() + "/.minimax/v2/sqlite/runtime-state.sqlite"
        var db: OpaquePointer?
        guard sqlite3_open_v2(dbPath, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX, nil) == SQLITE_OK, let handle = db else {
            if let db = db { sqlite3_close(db) }
            return []
        }
        defer { sqlite3_close(handle) }
        sqlite3_busy_timeout(handle, 800)

        // Only assistant tool calls count: a plain mention of "skydive" in chat text must not add a session.
        let usageSQL = """
        SELECT r.session_id, MAX(r.created_at_ms)
        FROM local_runtime_message_rows r, json_each(r.data_json, '$.tool_calls') tc
        WHERE r.role = 'assistant' AND r.data_json LIKE '%skydive%'
          AND (
            (instr(json_extract(tc.value, '$.tool_name'), 'mcp__skydive') > 0
              AND instr(json_extract(tc.value, '$.tool_name'), '__cu_') > 0)
            OR instr(json_extract(tc.value, '$.tool_call_args'), 'tools.mcp__skydive_cu__cu_') > 0
            OR instr(json_extract(tc.value, '$.tool_call_args'), 'tools.mcp__skydive-cu__cu_') > 0
            OR instr(json_extract(tc.value, '$.tool_call_args'), 'tools["mcp__skydive_cu__cu_') > 0
            OR instr(json_extract(tc.value, '$.tool_call_args'), 'tools["mcp__skydive-cu__cu_') > 0
            OR instr(json_extract(tc.value, '$.tool_call_args'), 'skydive-cu:skydive-cu') > 0
          )
        GROUP BY r.session_id
        """
        var used: [String: Double] = [:]
        var stmt: OpaquePointer?
        if sqlite3_prepare_v2(handle, usageSQL, -1, &stmt, nil) == SQLITE_OK {
            while sqlite3_step(stmt) == SQLITE_ROW {
                let sid = text(stmt, 0)
                let ms = sqlite3_column_double(stmt, 1)
                if !sid.isEmpty { used[sid] = ms }
            }
        }
        sqlite3_finalize(stmt)
        if used.isEmpty { return [] }

        let metaSQL = "SELECT session_id, COALESCE(title,''), COALESCE(history_relative_dir,''), COALESCE(updated_at_ms,0) FROM local_runtime_sessions"
        var out: [ChatSessionOption] = []
        let fm = FileManager.default
        let root = NSHomeDirectory() + "/.minimax/v2/sessions/"
        stmt = nil
        if sqlite3_prepare_v2(handle, metaSQL, -1, &stmt, nil) == SQLITE_OK {
            while sqlite3_step(stmt) == SQLITE_ROW {
                let sid = text(stmt, 0)
                guard let usedMs = used[sid] else { continue }
                let rawTitle = text(stmt, 1).trimmingCharacters(in: .whitespacesAndNewlines)
                let rel = text(stmt, 2).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                let updated = sqlite3_column_double(stmt, 3)
                if rel.isEmpty { continue }
                let path = root + rel + "/messages.jsonl"
                if !fm.fileExists(atPath: path) { continue }
                let title = rawTitle.isEmpty ? "未命名会话" : rawTitle
                out.append(ChatSessionOption(sessionId: sid, title: title, path: path, updatedMs: updated > 0 ? updated : usedMs))
            }
        }
        sqlite3_finalize(stmt)
        return out.sorted { $0.updatedMs > $1.updatedMs }
    }
}

func newestSessionMessagesPath() -> String? {
    let fm = FileManager.default
    let base = NSHomeDirectory() + "/.minimax/v2/sessions"
    guard let years = try? fm.contentsOfDirectory(atPath: base) else { return nil }
    var bestPath: String? = nil
    var bestDate = Date.distantPast
    for y in years {
        let yp = base + "/" + y
        guard let months = try? fm.contentsOfDirectory(atPath: yp) else { continue }
        for mo in months {
            let mp = yp + "/" + mo
            guard let days = try? fm.contentsOfDirectory(atPath: mp) else { continue }
            for d in days {
                let dp = mp + "/" + d
                guard let sessions = try? fm.contentsOfDirectory(atPath: dp) else { continue }
                for s in sessions {
                    let f = dp + "/" + s + "/messages.jsonl"
                    guard let attrs = try? fm.attributesOfItem(atPath: f), let m = attrs[.modificationDate] as? Date else { continue }
                    if m > bestDate { bestDate = m; bestPath = f }
                }
            }
        }
    }
    return bestPath
}

func chatStripSystem(_ s: String) -> String {
    var t = s
    if let re = try? NSRegularExpression(pattern: "<system-reminder[^>]*>[\\s\\S]*?</system-reminder>", options: []) {
        t = re.stringByReplacingMatches(in: t, options: [], range: NSRange(t.startIndex..., in: t), withTemplate: "")
    }
    if let re = try? NSRegularExpression(pattern: "<system-reminder[^>]*>[\\s\\S]*$", options: []) {
        t = re.stringByReplacingMatches(in: t, options: [], range: NSRange(t.startIndex..., in: t), withTemplate: "")
    }
    return t.trimmingCharacters(in: .whitespacesAndNewlines)
}

func chatExtractEntry(_ line: String) -> ChatEntry? {
    if !line.contains("\"role\":\"user\"") && !line.contains("\"role\":\"assistant\"") { return nil }
    guard let data = line.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let msg = obj["message"] as? [String: Any],
          let role = msg["role"] as? String, role == "user" || role == "assistant" else { return nil }
    var parts: [String] = []
    if let arr = msg["content"] as? [[String: Any]] {
        for item in arr where (item["type"] as? String) == "text" {
            if let t = item["text"] as? String { parts.append(t) }
        }
    } else if let s = msg["content"] as? String {
        parts.append(s)
    }
    var text = parts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    if role == "user" {
        text = chatStripSystem(text)
        if text.isEmpty { return nil }
    }
    if text.isEmpty { return nil }
    let key = (obj["message_id"] as? String) ?? "\(role)-\(text.prefix(40))"
    return ChatEntry(key: key, role: role, text: text)
}

func chatParseEntries(_ text: String, skipPartialFirst: Bool) -> [ChatEntry] {
    var lines = text.split(separator: "\n", omittingEmptySubsequences: true)
    if skipPartialFirst, !lines.isEmpty { lines.removeFirst() }
    var out: [ChatEntry] = []
    for line in lines {
        if let e = chatExtractEntry(String(line)) { out.append(e) }
    }
    return out
}

/// Walk backwards from the end of the transcript in blocks until enough visible text entries are found.
/// (Tool results can carry large images, so a fixed small tail window may contain no readable messages at all.)
func chatInitialLoad(_ path: String, want: Int = 16) -> (entries: [ChatEntry], offset: UInt64) {
    guard let fh = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { return ([], 0) }
    defer { try? fh.close() }
    guard let size = try? fh.seekToEnd() else { return ([], 0) }
    // Single pass over the tail: old transcripts can be hundreds of MB, and re-decoding a growing buffer
    // for every 512 KB block pegged the main thread for a minute when switching to a large session.
    let maxScan: UInt64 = 8 * 1024 * 1024
    let from = size > maxScan ? size - maxScan : 0
    guard (try? fh.seek(toOffset: from)) != nil,
          let data = try? fh.read(upToCount: Int(size - from)), !data.isEmpty else { return ([], size) }
    var text = String(decoding: data, as: UTF8.self)
    if from > 0 {
        guard let nl = text.firstIndex(of: "\n") else { return ([], size) }
        text = String(text[text.index(after: nl)...])
    }
    var entries: [ChatEntry] = []
    for line in text.split(separator: "\n", omittingEmptySubsequences: true).reversed() {
        if let e = chatExtractEntry(String(line)) {
            entries.append(e)
            if entries.count >= want { break }
        }
    }
    entries.reverse()
    return (entries, size)
}

func chatRefreshFromDisk() -> Bool {
    let store = ChatStore.shared
    guard let path = chatTargetMessagesPath() else { return false }
    let attrs = try? FileManager.default.attributesOfItem(atPath: path)
    guard let attrs = attrs, let size = (attrs[.size] as? NSNumber)?.uint64Value else { return false }
    if store.currentPath != path {
        store.currentPath = path
        let r = chatInitialLoad(path)
        store.entries = r.entries
        store.offset = r.offset
        return !r.entries.isEmpty
    }
    if size < store.offset { store.offset = 0 }
    if size == store.offset { return false }
    guard let fh = try? FileHandle(forReadingFrom: URL(fileURLWithPath: path)) else { return false }
    defer { try? fh.close() }
    do { try fh.seek(toOffset: store.offset) } catch { return false }
    guard let data = try? fh.readToEnd(), !data.isEmpty else { return false }
    guard let nlIdx = data.lastIndex(of: 10) else { return false }
    store.offset += UInt64(nlIdx - data.startIndex + 1)
    let chunk = data[data.startIndex...nlIdx]
    let text = String(decoding: chunk, as: UTF8.self)
    var changed = false
    for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
        if let e = chatExtractEntry(String(line)) {
            if !store.entries.contains(where: { $0.key == e.key }) { store.entries.append(e); changed = true }
        }
    }
    if store.entries.count > 30 { store.entries.removeFirst(store.entries.count - 30) }
    return changed
}

func chatCleanText(_ s: String, limit: Int = 260) -> String {
    var t = s
    t = t.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
    t = t.replacingOccurrences(of: "`", with: "")
    var out: [String] = []
    for raw in t.components(separatedBy: "\n") {
        var ln = raw
        let tr = ln.trimmingCharacters(in: .whitespaces)
        let dashOnly = tr.replacingOccurrences(of: "|", with: "").replacingOccurrences(of: "-", with: "").replacingOccurrences(of: ":", with: "").trimmingCharacters(in: .whitespaces)
        if tr.contains("|") && dashOnly.isEmpty { continue }
        if tr.hasPrefix("```") { continue }
        while ln.hasPrefix("#") { ln.removeFirst() }
        ln = ln.replacingOccurrences(of: "|", with: " ")
        while ln.contains("  ") { ln = ln.replacingOccurrences(of: "  ", with: " ") }
        out.append(ln)
    }
    t = out.joined(separator: "\n")
    while t.contains("\n\n\n") { t = t.replacingOccurrences(of: "\n\n\n", with: "\n\n") }
    t = t.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.count > limit { t = String(t.prefix(limit)) + "\u{2026}" }
    return t
}

func mcodeRunningApp() -> NSRunningApplication? {
    return NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier == "com.minimax.agent.cn" }
}

struct ChatScanResult {
    let composer: AXUIElement?
    let composerValue: String
    let sendButton: AXUIElement?
    let steerButton: AXUIElement?
}

func chatScan(_ appEl: AXUIElement) -> ChatScanResult {
    var composer: AXUIElement? = nil
    var bestW: CGFloat = 0
    var sendByDesc: AXUIElement? = nil
    var steerBtn: AXUIElement? = nil
    var buttons: [(AXUIElement, CGPoint, CGSize)] = []
    func walk(_ el: AXUIElement, _ depth: Int) {
        if depth > 30 { return }
        let role = axString(axAttr(el, kAXRoleAttribute)) ?? ""
        if role == "AXTextArea" {
            let sz = axSize(axAttr(el, kAXSizeAttribute)) ?? .zero
            if sz.width >= 200 && sz.height >= 12 && sz.height <= 220 {
                if composer == nil || sz.width >= bestW { composer = el; bestW = sz.width }
            }
        } else if role == "AXButton" {
            let desc = axString(axAttr(el, kAXDescriptionAttribute)) ?? ""
            let title = axString(axAttr(el, kAXTitleAttribute)) ?? ""
            let enabled = (axAttr(el, kAXEnabledAttribute) as? Bool) ?? true
            let dl = desc.lowercased()
            if enabled && title.isEmpty && (desc == "立即发送" || dl == "send now") { steerBtn = el }
            if title.isEmpty && (desc.contains("发送消息") || dl.contains("send message") || desc == "发送" || desc == "Send") { sendByDesc = el }
            let p = axPoint(axAttr(el, kAXPositionAttribute)) ?? .zero
            let sz = axSize(axAttr(el, kAXSizeAttribute)) ?? .zero
            if sz.width > 0 && sz.width <= 64 && sz.height > 0 && sz.height <= 64 { buttons.append((el, p, sz)) }
        }
        if let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
            for k in kids { walk(k, depth + 1) }
        }
    }
    if let wins = axAttr(appEl, kAXWindowsAttribute) as? [AXUIElement] {
        for w in wins { walk(w, 0) }
    }
    var send = sendByDesc
    if send == nil, let comp = composer {
        let cp = axPoint(axAttr(comp, kAXPositionAttribute)) ?? .zero
        let cs = axSize(axAttr(comp, kAXSizeAttribute)) ?? .zero
        var bestD = CGFloat.greatestFiniteMagnitude
        for (b, p, sz) in buttons {
            let d = hypot((p.x + sz.width / 2) - (cp.x + cs.width), (p.y + sz.height / 2) - (cp.y + cs.height / 2))
            if d < 110 && d < bestD { bestD = d; send = b }
        }
    }
    let val = composer.flatMap { axString(axAttr($0, kAXValueAttribute)) } ?? ""
    return ChatScanResult(composer: composer, composerValue: val.trimmingCharacters(in: .whitespacesAndNewlines), sendButton: send, steerButton: steerBtn)
}

func chatSubmitViaAX(_ text: String) -> Bool {
    guard let app = mcodeRunningApp() else { return false }
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appEl, 1.5)
    let target = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let s1 = chatScan(appEl)
    guard let comp = s1.composer else { return false }
    guard AXUIElementSetAttributeValue(comp, kAXValueAttribute as CFString, text as CFTypeRef) == .success else { return false }
    usleep(170_000)
    let s2 = chatScan(appEl)
    guard s2.composerValue == target, let send = s2.sendButton else { return false }
    guard ((axAttr(send, kAXEnabledAttribute) as? Bool) ?? true) else { return false }
    guard AXUIElementPerformAction(send, kAXPressAction as CFString) == .success else { return false }
    usleep(430_000)
    let s3 = chatScan(appEl)
    guard s3.composerValue != target else { return false }
    // A running turn first puts the message into MCode's queue: press its "立即发送" button to steer it into the running turn now.
    if let steer = s3.steerButton {
        _ = AXUIElementPerformAction(steer, kAXPressAction as CFString)
        usleep(220_000)
    }
    return true
}

func chatSubmitViaForeground(_ text: String) -> Bool {
    guard let app = mcodeRunningApp() else { return false }
    let prevPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    app.activate(options: [.activateAllWindows])
    usleep(280_000)
    guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.minimax.agent.cn" else { return false }
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appEl, 1.5)
    let target = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let s1 = chatScan(appEl)
    var usedAXValue = false
    if let comp = s1.composer {
        if AXUIElementSetAttributeValue(comp, kAXValueAttribute as CFString, text as CFTypeRef) == .success {
            usleep(150_000)
            usedAXValue = chatScan(appEl).composerValue == target
        }
    }
    if !usedAXValue {
        pressCombo("cmd+a")
        usleep(90_000)
        _ = pasteText(text)
        usleep(180_000)
    }
    pressCombo("Return")
    usleep(470_000)
    let s2 = chatScan(appEl)
    let ok = s2.composerValue != target
    if ok, let steer = s2.steerButton {
        _ = AXUIElementPerformAction(steer, kAXPressAction as CFString)
        usleep(200_000)
    }
    if let pp = prevPid, pp != app.processIdentifier, let pa = NSRunningApplication(processIdentifier: pp) {
        pa.activate(options: [.activateAllWindows])
        usleep(120_000)
    }
    return ok
}
final class FirstMouseButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { return true }
}

final class FirstMouseField: NSTextField {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { return true }
}

/// Root view: tracks pointer hover so the close glyph only appears while the pointer is over the overlay.
final class ChatRootView: NSView {
    var onHover: ((Bool) -> Void)?
    private var hoverArea: NSTrackingArea?
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let a = hoverArea { removeTrackingArea(a) }
        let a = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(a)
        hoverArea = a
    }
    override func mouseEntered(with event: NSEvent) { onHover?(true) }
    override func mouseExited(with event: NSEvent) { onHover?(false) }
}

/// The MiniMax little octopus: the app's streaming mascot (16x15 sprite sheet of 64px frames, 240 frames, 10s loop)
/// floating above the glass pill: gently bobbing, hopping when a message is sent or a reply arrives, glowing while listening.
final class OctopusView: NSView {
    var frames: [NSImage] = []
    var listening = false { didSet { needsDisplay = true } }
    var onTap: (() -> Void)?
    private var ticker: Timer?
    private let born = Date()
    private var hopAt: Date?
    private let fps = 24.0

    override var isOpaque: Bool { false }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            if ticker == nil {
                let t = Timer(timeInterval: 1.0 / 24.0, repeats: true) { [weak self] _ in self?.needsDisplay = true }
                RunLoop.main.add(t, forMode: .common)
                ticker = t
            }
        } else {
            ticker?.invalidate()
            ticker = nil
        }
    }

    func hop() {
        hopAt = Date()
        needsDisplay = true
    }

    static func loadFrames() -> [NSImage] {
        let exe = Bundle.main.executablePath ?? CommandLine.arguments[0]
        let candidates = [
            (exe as NSString).deletingLastPathComponent + "/octopus-sprite.webp",
            chatCacheDir() + "/octopus-sprite.webp",
        ]
        var sprite: CGImage? = nil
        for p in candidates {
            if let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil),
               let img = CGImageSourceCreateImageAtIndex(src, 0, nil) { sprite = img; break }
        }
        guard let img = sprite else { return [] }
        let cw = img.width / 16, ch = img.height / 15
        guard cw > 0, ch > 0 else { return [] }
        var out: [NSImage] = []
        out.reserveCapacity(240)
        for r in 0..<15 {
            for c in 0..<16 {
                if let f = img.cropping(to: CGRect(x: c * cw, y: r * ch, width: cw, height: ch)) {
                    out.append(NSImage(cgImage: f, size: NSSize(width: 56, height: 56)))
                }
            }
        }
        return out
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let t = Date().timeIntervalSince(born)
        var lift = CGFloat(sin(t * 2 * Double.pi / 2.6)) * 2.2
        if let h = hopAt {
            let dt = Date().timeIntervalSince(h)
            if dt < 0.5 { lift += CGFloat(sin(dt / 0.5 * Double.pi)) * 7.0 } else { hopAt = nil }
        }
        let c = CGPoint(x: bounds.midX, y: bounds.midY + lift)
        let pulse: CGFloat
        if listening {
            pulse = 0.32 + 0.16 * CGFloat(sin(t * 2 * Double.pi / 1.05))
        } else {
            pulse = 0.15
        }
        let glowR = bounds.width * 0.5
        let colors = [
            NSColor(srgbRed: 0.18, green: 0.65, blue: 1.0, alpha: pulse).cgColor,
            NSColor(srgbRed: 0.18, green: 0.65, blue: 1.0, alpha: 0).cgColor,
        ] as CFArray
        if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0.3, 1.0]) {
            ctx.drawRadialGradient(grad, startCenter: c, startRadius: 0, endCenter: c, endRadius: glowR, options: [])
        }
        guard !frames.isEmpty else { return }
        let idx = Int(t * fps) % frames.count
        let inset: CGFloat = 4
        let dst = NSRect(x: inset, y: inset + lift, width: bounds.width - inset * 2, height: bounds.height - inset * 2)
        frames[idx].draw(in: dst, from: .zero, operation: .sourceOver, fraction: 1.0, respectFlipped: true, hints: [.interpolation: NSImageInterpolation.high.rawValue])
    }

    override func mouseDown(with event: NSEvent) {
        onTap?()
    }
}

/// The little pulsing dots Skydive shows inside its pill while it is listening or working.
final class ActivityDotsView: NSView {
    var active = false {
        didSet { if active != oldValue { needsDisplay = true } }
    }
    private var ticker: Timer?
    private let born = Date()
    override var isOpaque: Bool { false }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            if ticker == nil {
                let t = Timer(timeInterval: 1.0 / 20.0, repeats: true) { [weak self] _ in
                    guard let s = self, s.active else { return }
                    s.needsDisplay = true
                }
                RunLoop.main.add(t, forMode: .common)
                ticker = t
            }
        } else {
            ticker?.invalidate()
            ticker = nil
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        if !active { ctx.clear(bounds); return }
        let t = Date().timeIntervalSince(born)
        let n = 4
        let r: CGFloat = 1.9
        let gap: CGFloat = 6.0
        let x0 = bounds.midX - CGFloat(n - 1) * gap / 2
        let y = bounds.midY
        ctx.setFillColor(NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 1).cgColor)
        for i in 0..<n {
            let ph = t * 2 * Double.pi / 1.1 - Double(i) * 0.55
            let a = 0.22 + 0.68 * CGFloat(max(0, sin(ph)))
            ctx.setAlpha(a)
            ctx.fillEllipse(in: CGRect(x: x0 + CGFloat(i) * gap - r, y: y - r, width: r * 2, height: r * 2))
        }
        ctx.setAlpha(1)
    }
}

struct ChatBubbleItem {
    let isUser: Bool
    let rect: NSRect
    let textRect: NSRect
    let text: NSAttributedString
}

/// Skydive-style floating subtitles: assistant replies as white callout bubbles, user messages as small dark glass bubbles.
/// Display only: bubbles are click-through so they never steal clicks from the app underneath.
final class ChatBubblesView: NSView {
    private var items: [ChatBubbleItem] = []
    override var isOpaque: Bool { false }
    static let columnWidth: CGFloat = 348
    static let padX: CGFloat = 11
    static let padY: CGFloat = 7.5
    static let gap: CGFloat = 6
    static let maxHeight: CGFloat = 236

    static func measure(_ body: String, isUser: Bool) -> (NSAttributedString, NSSize) {
        let font = NSFont.systemFont(ofSize: 13, weight: .medium)
        let color: NSColor = isUser
            ? NSColor(srgbRed: 0.96, green: 0.80, blue: 0.40, alpha: 1.0)
            : NSColor(srgbRed: 0.07, green: 0.08, blue: 0.11, alpha: 1.0)
        let para = NSMutableParagraphStyle()
        para.lineSpacing = 2
        para.lineBreakMode = .byWordWrapping
        let a = NSAttributedString(string: body, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: para])
        let bw = columnWidth - padX * 2
        let b = a.boundingRect(with: NSSize(width: bw, height: 4000), options: [.usesLineFragmentOrigin, .usesFontLeading])
        let w = min(bw, ceil(b.width))
        let h = max(16, ceil(b.height))
        return (a, NSSize(width: w + padX * 2, height: h + padY * 2))
    }

    static func build(entries: [ChatEntry], viewWidth: CGFloat) -> (items: [ChatBubbleItem], height: CGFloat) {
        var picked: [(ChatEntry, NSAttributedString, NSSize)] = []
        var total: CGFloat = 0
        for e in entries.reversed() {
            let body = chatCleanText(e.text, limit: 150)
            if body.isEmpty { continue }
            let (attr, sz) = measure(body, isUser: e.role == "user")
            let added = sz.height + (picked.isEmpty ? 0 : gap)
            if total + added > maxHeight && !picked.isEmpty { break }
            picked.append((e, attr, sz))
            total += added
        }
        guard !picked.isEmpty else { return ([], 0) }
        let colLeft = (viewWidth - columnWidth) / 2
        var items: [ChatBubbleItem] = []
        var y: CGFloat = 0
        for (e, attr, sz) in picked {
            let isUser = e.role == "user"
            let x = isUser ? colLeft + columnWidth - sz.width : colLeft
            let rect = NSRect(x: x, y: y, width: sz.width, height: sz.height)
            let tr = NSRect(x: rect.minX + padX, y: rect.minY + padY, width: sz.width - padX * 2, height: sz.height - padY * 2)
            items.append(ChatBubbleItem(isUser: isUser, rect: rect, textRect: tr, text: attr))
            y += sz.height + gap
        }
        return (items, y - gap)
    }

    func setItems(_ list: [ChatBubbleItem]) {
        items = list
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        for it in items {
            let path = CGPath(roundedRect: it.rect, cornerWidth: 13, cornerHeight: 13, transform: nil)
            ctx.saveGState()
            ctx.setShadow(offset: CGSize(width: 0, height: -2), blur: 9, color: NSColor(white: 0, alpha: 0.25).cgColor)
            ctx.addPath(path)
            if it.isUser {
                ctx.setFillColor(NSColor(srgbRed: 0.06, green: 0.07, blue: 0.10, alpha: 0.72).cgColor)
            } else {
                ctx.setFillColor(NSColor(srgbRed: 0.97, green: 0.97, blue: 0.98, alpha: 0.96).cgColor)
            }
            ctx.fillPath()
            ctx.restoreGState()
        }
        for it in items {
            it.text.draw(with: it.textRect, options: [.usesLineFragmentOrigin, .usesFontLeading])
        }
    }
}

final class ChatPanel: NSPanel {
    var onEscape: (() -> Void)?
    var keyArmed = false
    override var canBecomeKey: Bool { keyArmed }
    override var canBecomeMain: Bool { false }
    override func sendEvent(_ event: NSEvent) {
        // Only a deliberate click arms the pill to take the keyboard; showing it at startup never steals typing.
        if event.type == .leftMouseDown || event.type == .rightMouseDown || event.type == .otherMouseDown { keyArmed = true }
        if event.type == .keyDown && event.keyCode == 53 { onEscape?(); return }
        super.sendEvent(event)
    }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { onEscape?(); return }
        super.keyDown(with: event)
    }
}

final class AgentCursorView: NSView {
    var tipPoint: CGPoint = .zero
    var ripplePoint: CGPoint = .zero
    var rippleStart: TimeInterval = 0
    static let arrow: [(CGFloat, CGFloat)] = [(0, 0), (0, -18), (4.6, -13.8), (7.8, -21), (10.8, -19.6), (7.7, -12.4), (12.6, -12.4)]
    override var isOpaque: Bool { false }
    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        let tip = tipPoint
        let now = Date().timeIntervalSince1970
        let dt = now - rippleStart
        if dt >= 0 && dt < 0.5 {
            let t = CGFloat(dt / 0.5)
            let r = 5 + 30 * t
            ctx.setStrokeColor(CGColor(srgbRed: 0.145, green: 0.39, blue: 0.92, alpha: CGFloat(0.85) * (1 - t)))
            ctx.setLineWidth(2.4)
            ctx.strokeEllipse(in: CGRect(x: ripplePoint.x - r, y: ripplePoint.y - r, width: r * 2, height: r * 2))
            ctx.setFillColor(CGColor(srgbRed: 0.145, green: 0.39, blue: 0.92, alpha: CGFloat(0.35) * (1 - t)))
            ctx.fillEllipse(in: CGRect(x: ripplePoint.x - 3, y: ripplePoint.y - 3, width: 6, height: 6))
        }
        let p = CGMutablePath()
        for (i, pt) in AgentCursorView.arrow.enumerated() {
            let cg = CGPoint(x: tip.x + pt.0, y: tip.y + pt.1)
            if i == 0 { p.move(to: cg) } else { p.addLine(to: cg) }
        }
        p.closeSubpath()
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -1.5), blur: 3, color: CGColor(gray: 0, alpha: 0.35))
        ctx.addPath(p)
        ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        ctx.fillPath()
        ctx.restoreGState()
        ctx.addPath(p)
        ctx.setStrokeColor(CGColor(srgbRed: 0.145, green: 0.39, blue: 0.92, alpha: 1))
        ctx.setLineWidth(2.0)
        ctx.setLineJoin(.round)
        ctx.strokePath()
    }
}

func haloPidPath() -> String { chatCacheDir() + "/halo.pid" }

/// Region occupied by the camera notch (or the menu-bar centre on notch-less screens), in screen coordinates.
func notchHaloRect(for screen: NSScreen) -> NSRect {
    let f = screen.frame
    let top = screen.safeAreaInsets.top
    if top > 0, let l = screen.auxiliaryTopLeftArea, let r = screen.auxiliaryTopRightArea, r.minX > l.maxX + 8 {
        let h = max(top, l.height)
        return NSRect(x: l.maxX, y: f.maxY - h, width: r.minX - l.maxX, height: h)
    }
    return NSRect(x: f.midX - 89, y: f.maxY - 30, width: 178, height: 30)
}

/// A pulsing blue glow ring around the notch; click-through and never key.
final class NotchHaloView: NSView {
    var intensity: CGFloat = 0 {
        didSet { if abs(intensity - oldValue) > 0.004 { needsDisplay = true } }
    }
    override var isOpaque: Bool { false }
    override func draw(_ dirtyRect: NSRect) {
        guard intensity > 0.01, let ctx = NSGraphicsContext.current?.cgContext else { return }
        let ring = NSRect(x: 12, y: 16, width: bounds.width - 24, height: bounds.height - 16)
        guard ring.width > 8, ring.height > 8 else { return }
        let radius = min(ring.height / 2, 26)
        let path = CGPath(roundedRect: ring, cornerWidth: radius, cornerHeight: radius, transform: nil)
        let i = max(0, min(1, intensity))
        ctx.saveGState()
        ctx.setShadow(offset: .zero, blur: 15, color: CGColor(srgbRed: 0.18, green: 0.65, blue: 1.0, alpha: 0.9 * i))
        ctx.addPath(path)
        ctx.setStrokeColor(CGColor(srgbRed: 0.18, green: 0.65, blue: 1.0, alpha: 0.45 * i))
        ctx.setLineWidth(7)
        ctx.setLineCap(.round)
        ctx.strokePath()
        ctx.restoreGState()
        ctx.saveGState()
        ctx.addPath(path)
        ctx.setStrokeColor(CGColor(srgbRed: 0.18, green: 0.65, blue: 1.0, alpha: 0.95 * i))
        ctx.setLineWidth(2.2)
        ctx.setLineCap(.round)
        ctx.strokePath()
        ctx.restoreGState()
    }
}

/// Lightweight background app that draws the notch halo while AI desktop operations are happening.
final class HaloController: NSObject, NSApplicationDelegate {
    var panel: NSPanel!
    var view: NotchHaloView!
    var timer: Timer?
    var leaseTimer: Timer?
    var signalSource: DispatchSourceSignal?
    var lastCursorTs: Double = 0
    var lastTargetTs: Double = 0
    var lastBeaconTs: Double = 0
    var activityUntil: TimeInterval = 0
    var intensity: CGFloat = 0
    var noServerSince: Date?
    var ownerPid: Int32 = 0

    func applicationDidFinishLaunching(_ notification: Notification) {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let notch = screen.map { notchHaloRect(for: $0) } ?? NSRect(x: 0, y: 0, width: 178, height: 30)
        let padX: CGFloat = 34
        let padBottom: CGFloat = 36
        let w = notch.width + padX * 2
        let h = notch.height + padBottom
        let rect = NSRect(x: notch.midX - w / 2, y: notch.maxY - h, width: w, height: h)
        let p = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()) + 2)
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        p.hidesOnDeactivate = false
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        let v = NotchHaloView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        v.wantsLayer = true
        v.layer?.backgroundColor = NSColor.clear.cgColor
        p.contentView = v
        panel = p
        view = v

        let t = Timer(timeInterval: 1.0 / 40.0, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        leaseTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.checkServerLease() }

        signal(SIGTERM, SIG_IGN)
        let src = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        src.setEventHandler { NSApp.terminate(nil) }
        src.resume()
        signalSource = src
    }

    func checkServerLease() {
        var alive = false
        if ownerPid > 0 {
            // Tied to the Mini App server process that launched this daemon.
            if kill(ownerPid, 0) == 0 || errno == EPERM { alive = true }
        } else {
            let dir = chatCacheDir() + "/servers"
            let fm = FileManager.default
            let items = (try? fm.contentsOfDirectory(atPath: dir)) ?? []
            for name in items {
                guard let p = Int32(name) else { continue }
                if kill(p, 0) == 0 || errno == EPERM {
                    alive = true
                } else {
                    try? fm.removeItem(atPath: dir + "/" + name)
                }
            }
        }
        if alive {
            noServerSince = nil
        } else {
            let now = Date()
            if let since = noServerSince {
                if now.timeIntervalSince(since) > 3.0 { NSApp.terminate(nil) }
            } else {
                noServerSince = now
            }
        }
    }

    func tick() {
        let now = Date().timeIntervalSince1970
        if isScreenLocked() {
            if panel.isVisible { panel.orderOut(nil) }
            intensity = 0
            view.intensity = 0
            return
        }
        let dir = chatCacheDir()
        if let d = try? Data(contentsOf: URL(fileURLWithPath: dir + "/agent-cursor.json")),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let ts = o["ts"] as? Double, ts > lastCursorTs {
            lastCursorTs = ts
            if now - ts < 4.0 { activityUntil = max(activityUntil, now + 1.7) }
        }
        if let d = try? Data(contentsOf: URL(fileURLWithPath: dir + "/agent-target.json")),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let ts = o["ts"] as? Double, ts > lastTargetTs {
            lastTargetTs = ts
            if now - ts < 5.0 { activityUntil = max(activityUntil, now + 1.7) }
        }
        if let d = try? Data(contentsOf: URL(fileURLWithPath: dir + "/ai-activity.json")),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let ts = o["ts"] as? Double, ts > lastBeaconTs {
            lastBeaconTs = ts
            let hold = max(0.8, min(15.0, (o["hold"] as? Double) ?? 4.0))
            if now - ts < 30.0 { activityUntil = max(activityUntil, ts + hold) }
        }
        if now < activityUntil {
            let pulse = 0.45 + 0.45 * (0.5 + 0.5 * CGFloat(sin(now * 2.0 * Double.pi / 1.05)))
            intensity = pulse
            view.intensity = pulse
            if !panel.isVisible { panel.orderFrontRegardless() }
        } else if intensity > 0.01 {
            intensity = max(0, intensity - 0.07)
            view.intensity = intensity
        } else if panel.isVisible {
            panel.orderOut(nil)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        leaseTimer?.invalidate()
        signalSource?.cancel()
        if let p = try? String(contentsOfFile: haloPidPath(), encoding: .utf8),
           let pid = Int32(p.trimmingCharacters(in: .whitespacesAndNewlines)), pid == getpid() {
            try? FileManager.default.removeItem(atPath: haloPidPath())
        }
    }
}

var haloControllerRef: HaloController? = nil

func cmdHalo(_ a: Args) {
    let pidPath = haloPidPath()
    if a.bool("stop") {
        if let pidS = try? String(contentsOfFile: pidPath), let pid = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), kill(pid, SIGTERM) == 0 {
            emit(["ok": true, "stopped": Int(pid)])
        } else {
            emit(["ok": true, "stopped": 0])
        }
        return
    }
    if a.bool("daemon") {
        if let pidS = try? String(contentsOfFile: pidPath), let pid = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), pid != getpid(), kill(pid, 0) == 0 {
            // Take over from a previous instance: ask it to quit and wait briefly before giving up.
            _ = kill(pid, SIGTERM)
            var stopped = false
            for _ in 0..<12 {
                usleep(50_000)
                if kill(pid, 0) != 0 { stopped = true; break }
            }
            if !stopped {
                emit(["ok": true, "alreadyRunning": true, "pid": Int(pid)])
                return
            }
        }
        try? "\(getpid())".write(toFile: pidPath, atomically: true, encoding: .utf8)
        let app = NSApplication.shared
        let controller = HaloController()
        controller.ownerPid = Int32(a.int("owner") ?? 0)
        haloControllerRef = controller
        app.delegate = controller
        app.setActivationPolicy(.accessory)
        app.run()
        return
    }
    var running = false
    var pidOut = 0
    if let pidS = try? String(contentsOfFile: pidPath), let p = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), kill(p, 0) == 0 {
        running = true
        pidOut = Int(p)
    }
    emit(["ok": true, "running": running, "pid": pidOut])
}

final class ChatController: NSObject, NSApplicationDelegate, NSTextFieldDelegate, NSWindowDelegate {
    var panel: ChatPanel!
    var rootView: ChatRootView!
    var pillView: NSView!
    var pillContent: NSView!
    var octopusView: OctopusView!
    var dotsView: ActivityDotsView!
    var bubblesView: ChatBubblesView!
    var inputField: FirstMouseField!
    var sessionButton: FirstMouseButton!
    var sessionOptions: [ChatSessionOption] = []
    var sessionScannedAt = Date.distantPast
    var sessionScanning = false
    var sessionTimer: Timer?
    var shownFollowPath: String?
    var shownFollowInit = false
    var closeButton: FirstMouseButton!
    var collapseButton: FirstMouseButton!
    var collapsed = false
    var micButton: FirstMouseButton!
    var voiceActive = false
    var voiceEventsPath = ""
    var voiceOffset: UInt64 = 0
    var voiceTimer: Timer?
    var voiceStartedAt = Date()
    var voiceSavedText = ""
    var voiceGotListening = false
    var voiceListeningAt = Date()
    var voiceRetried = false
    var timer: Timer?
    var leaseTimer: Timer?
    var pointerTimer: Timer?
    var agentPanel: NSPanel?
    var agentView: AgentCursorView?
    var agentLastTs: Double = 0
    var agentLastEventAt: TimeInterval = 0
    var agentCursorVisible = false
    var noServerSince: Date?
    var signalSource: DispatchSourceSignal?
    var renderedKey = ""
    var errorText = ""
    var sending = false
    var lastAssistantHopKey = ""
    var lastEscAt: Date?
    var topY: CGFloat = 0
    let panelWidth: CGFloat = 420
    let pillWidth: CGFloat = 404
    let pillHeight: CGFloat = 46
    let octoBox: CGFloat = 64
    let octoRise: CGFloat = 48
    let inkColor = NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 1.0)

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Minimal Edit menu so Cmd+A/C/V work inside the input field
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        appItem.submenu = NSMenu()
        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(NSMenuItem(title: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editMenu.addItem(NSMenuItem(title: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editItem.submenu = editMenu
        NSApp.mainMenu = mainMenu

        let screen = NSScreen.main ?? NSScreen.screens.first
        let vis = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        topY = vis.maxY - 8
        let W = panelWidth
        let H: CGFloat = octoRise + pillHeight
        panel = ChatPanel(contentRect: NSRect(x: vis.midX - W / 2, y: topY - H, width: W, height: H), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        // Fullscreen SDL/LÖVE games (Balatro, etc.) raise their window to CGShieldingWindowLevel() (2147483628),
        // far above .statusBar (25). Sit at shielding + 2 (2147483630), one below the absolute max level, so the
        // capsule stays above every app/game; the AI cursor overlay sits at the max level (shielding + 3) above it.
        panel.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()) + 2)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovableByWindowBackground = true
        panel.delegate = self

        let root = ChatRootView(frame: NSRect(x: 0, y: 0, width: W, height: H))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor.clear.cgColor
        root.onHover = { [weak self] inside in self?.closeButton?.isHidden = !inside }
        rootView = root

        // ---- floating glass pill (the "Talk or type" bar) ----
        let pill = NSView(frame: NSRect(x: (W - pillWidth) / 2, y: H - octoRise - pillHeight, width: pillWidth, height: pillHeight))
        pill.wantsLayer = true
        pill.layer?.backgroundColor = NSColor.clear.cgColor
        pill.appearance = NSAppearance(named: .aqua) // light liquid glass, like Skydive's pill, on any wallpaper
        root.addSubview(pill)
        pillView = pill

        let content: NSView
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView(frame: pill.bounds)
            glass.autoresizingMask = [.width, .height]
            glass.cornerRadius = pillHeight / 2
            glass.style = .regular
            if #available(macOS 27.0, *) { glass.effectIsInteractive = true }
            let inner = NSView(frame: pill.bounds)
            inner.autoresizingMask = [.width, .height]
            inner.wantsLayer = true
            inner.layer?.backgroundColor = NSColor.clear.cgColor
            glass.contentView = inner
            pill.addSubview(glass)
            content = inner
        } else {
            let fx = NSVisualEffectView(frame: pill.bounds)
            fx.autoresizingMask = [.width, .height]
            fx.material = .popover
            fx.blendingMode = .behindWindow
            fx.state = .active
            fx.appearance = NSAppearance(named: .aqua)
            fx.wantsLayer = true
            fx.layer?.cornerRadius = pillHeight / 2
            fx.layer?.masksToBounds = true
            fx.layer?.borderWidth = 1
            fx.layer?.borderColor = NSColor(white: 1, alpha: 0.55).cgColor
            pill.addSubview(fx)
            let tint = NSView(frame: pill.bounds)
            tint.autoresizingMask = [.width, .height]
            tint.wantsLayer = true
            tint.layer?.backgroundColor = NSColor(white: 1, alpha: 0.42).cgColor
            pill.addSubview(tint)
            let inner = NSView(frame: pill.bounds)
            inner.autoresizingMask = [.width, .height]
            inner.wantsLayer = true
            inner.layer?.backgroundColor = NSColor.clear.cgColor
            pill.addSubview(inner)
            content = inner
        }
        pillContent = content

        inputField = FirstMouseField(frame: NSRect(x: 34, y: 12, width: pillWidth - 34 - 114, height: 22))
        inputField.isBordered = false
        inputField.drawsBackground = false
        inputField.focusRingType = .none
        inputField.font = NSFont.systemFont(ofSize: 14, weight: .medium)
        inputField.textColor = inkColor
        inputField.usesSingleLineMode = true
        inputField.cell?.wraps = false
        inputField.cell?.isScrollable = true
        applyInputPlaceholder(chatDefaultPlaceholder())
        inputField.delegate = self
        content.addSubview(inputField)

        dotsView = ActivityDotsView(frame: NSRect(x: pillWidth - 78, y: 13, width: 26, height: 20))
        content.addSubview(dotsView)

        micButton = FirstMouseButton(title: "", target: self, action: #selector(micTapped))
        micButton.isBordered = false
        micButton.wantsLayer = true
        micButton.layer?.backgroundColor = NSColor(srgbRed: 0.04, green: 0.04, blue: 0.05, alpha: 1.0).cgColor
        micButton.layer?.cornerRadius = 17
        micButton.imagePosition = .imageOnly
        micButton.toolTip = "语音输入"
        micButton.frame = NSRect(x: pillWidth - 40, y: 6, width: 34, height: 34)
        setMicIdle()
        content.addSubview(micButton)

        sessionButton = FirstMouseButton(title: "", target: self, action: #selector(sessionTapped))
        sessionButton.isBordered = false
        sessionButton.image = NSImage(systemSymbolName: "bubble.left.and.bubble.right", accessibilityDescription: "选择会话")?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold))
        sessionButton.imagePosition = .imageOnly
        sessionButton.contentTintColor = NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.62)
        sessionButton.toolTip = "跟随最新会话（点击选择）"
        sessionButton.frame = NSRect(x: pillWidth - 108, y: 9, width: 28, height: 28)
        content.addSubview(sessionButton)

        closeButton = FirstMouseButton(title: "", target: self, action: #selector(closeTapped))
        closeButton.isBordered = false
        closeButton.isHidden = true
        closeButton.image = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: "收起")?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 10, weight: .bold))
        closeButton.imagePosition = .imageOnly
        closeButton.contentTintColor = NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.55)
        closeButton.toolTip = "收起（或连按两下 Esc）"
        closeButton.frame = NSRect(x: 8, y: 13, width: 20, height: 20)
        content.addSubview(closeButton)

        // ---- collapsed launcher orb: stays on screen so the overlay can always be expanded again ----
        collapseButton = FirstMouseButton(title: "", target: self, action: #selector(expandTapped))
        collapseButton.isBordered = false
        collapseButton.wantsLayer = true
        collapseButton.layer?.backgroundColor = NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.86).cgColor
        collapseButton.layer?.cornerRadius = 14
        collapseButton.layer?.borderWidth = 1
        collapseButton.layer?.borderColor = NSColor(white: 1, alpha: 0.35).cgColor
        collapseButton.image = NSImage(systemSymbolName: "chevron.up", accessibilityDescription: "展开小窗")?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 11, weight: .bold))
        collapseButton.imagePosition = .imageOnly
        collapseButton.contentTintColor = .white
        collapseButton.toolTip = "展开小窗"
        collapseButton.frame = NSRect(x: 34, y: 8, width: 28, height: 28)
        collapseButton.isHidden = true
        collapseButton.autoresizingMask = []
        root.addSubview(collapseButton)

        // ---- floating subtitles below the pill ----
        bubblesView = ChatBubblesView(frame: NSRect(x: 0, y: 0, width: W, height: 0))
        bubblesView.isHidden = true
        root.addSubview(bubblesView)

        // ---- the little octopus perched on top of the pill ----
        octopusView = OctopusView(frame: NSRect(x: (W - octoBox) / 2, y: H - 63, width: octoBox, height: octoBox))
        octopusView.frames = OctopusView.loadFrames()
        octopusView.onTap = { [weak self] in self?.focusInput() }
        root.addSubview(octopusView)

        panel.contentView = root
        panel.onEscape = { [weak self] in self?.escapePressed() }
        // Never makeKey here: the overlay must not steal typing from whatever app the user is working in.
        panel.orderFrontRegardless()

        // Follow Space switches and app activations (native fullscreen games live in their own Space)
        // and bring the overlay back to the front each time.
        let wc = NSWorkspace.shared.notificationCenter
        wc.addObserver(self, selector: #selector(overlayReassert), name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
        wc.addObserver(self, selector: #selector(overlayReassert), name: NSWorkspace.didActivateApplicationNotification, object: nil)

        signal(SIGTERM, SIG_IGN)
        let src = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        src.setEventHandler { NSApp.terminate(nil) }
        src.resume()
        signalSource = src

        _ = chatRefreshFromDisk()
        rebuild(force: true)
        updateSessionButton()
        refreshSessionOptions()
        sessionTimer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            self?.refreshSessionOptions()
        }

        timer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { [weak self] _ in
            self?.poll()
        }
        leaseTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.checkServerLease()
        }
        // Click-through: the overlay only takes mouse events while the pointer is over the glass pill.
        // Everything else (octopus, bubbles, transparent margins) passes clicks straight to the app/game below.
        panel.ignoresMouseEvents = true
        let pt = Timer(timeInterval: 1.0 / 40.0, repeats: true) { [weak self] _ in
            self?.updatePointerPassthrough()
            self?.updateAgentCursor()
        }
        RunLoop.main.add(pt, forMode: .common)
        pointerTimer = pt

        // ---- AI agent cursor overlay: a separate pointer the plugin draws while the engine works in the background ----
        let S: CGFloat = 96
        let ap = NSPanel(contentRect: NSRect(x: -400, y: -400, width: S, height: S), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        ap.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()) + 3)
        ap.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        ap.hidesOnDeactivate = false
        ap.isOpaque = false
        ap.backgroundColor = .clear
        ap.hasShadow = false
        ap.ignoresMouseEvents = true
        let av = AgentCursorView(frame: NSRect(x: 0, y: 0, width: S, height: S))
        av.tipPoint = CGPoint(x: 24, y: 72)
        av.wantsLayer = true
        av.layer?.backgroundColor = NSColor.clear.cgColor
        ap.contentView = av
        agentPanel = ap
        agentView = av

        registerChatHotKey()
    }

    func updateAgentCursor() {
        guard let ap = agentPanel, let av = agentView else { return }
        let now = Date().timeIntervalSince1970
        if let d = try? Data(contentsOf: URL(fileURLWithPath: chatCacheDir() + "/agent-cursor.json")),
           let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let ts = o["ts"] as? Double, ts > agentLastTs,
           let x = o["x"] as? Double, let y = o["y"] as? Double {
            agentLastTs = ts
            let kind = (o["kind"] as? String) ?? "move"
            let h0 = NSScreen.screens.first(where: { $0.frame.origin == .zero })?.frame.height ?? (NSScreen.screens.first?.frame.height ?? 900)
            let ns = NSPoint(x: CGFloat(x), y: h0 - CGFloat(y))
            let onScreen = NSScreen.screens.contains { $0.frame.contains(ns) }
            if onScreen && abs(now - ts) < 4.0 && !isScreenLocked() {
                let tipX: CGFloat = 24, tipY: CGFloat = 72
                av.tipPoint = CGPoint(x: tipX, y: tipY)
                ap.setFrameOrigin(NSPoint(x: ns.x - tipX, y: ns.y - tipY))
                if !agentCursorVisible || !ap.isVisible {
                    ap.orderFrontRegardless()
                    agentCursorVisible = true
                }
                agentLastEventAt = now
                if kind != "move" {
                    av.ripplePoint = CGPoint(x: tipX, y: tipY)
                    av.rippleStart = now
                }
                av.needsDisplay = true
            }
        }
        if agentCursorVisible {
            if isScreenLocked() {
                ap.orderOut(nil)
                agentCursorVisible = false
                return
            }
            if now - agentLastEventAt > 4.2 {
                ap.orderOut(nil)
                agentCursorVisible = false
                return
            }
            let dt = now - av.rippleStart
            if dt >= 0 && dt < 0.55 { av.needsDisplay = true }
        }
    }

    func updatePointerPassthrough() {
        if !panel.isVisible || isScreenLocked() { return }
        // Never toggle while a button is down: dropping mouse capture mid-click or mid-drag breaks the gesture.
        if NSEvent.pressedMouseButtons != 0 { return }
        let p = NSEvent.mouseLocation
        let activeView: NSView = collapsed ? collapseButton : pillView
        let activeOnScreen = panel.convertToScreen(activeView.convert(activeView.bounds, to: nil))
        let overActive = activeOnScreen.contains(p)
        if panel.ignoresMouseEvents != !overActive { panel.ignoresMouseEvents = !overActive }
        if !collapsed && closeButton.isHidden != !overActive { closeButton.isHidden = !overActive }
    }

    func setMicIdle() {
        micButton.image = NSImage(systemSymbolName: "mic.fill", accessibilityDescription: "语音输入")?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        micButton.contentTintColor = .white
        micButton.needsDisplay = true
    }

    func setMicActive() {
        micButton.image = NSImage(systemSymbolName: "stop.fill", accessibilityDescription: "取消语音")?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 11, weight: .bold))
        micButton.contentTintColor = .white
        micButton.needsDisplay = true
    }

    func focusInput() {
        panel.keyArmed = true
        panel.makeKey()
        if !voiceActive { panel.makeFirstResponder(inputField) }
    }

    func windowDidResignKey(_ notification: Notification) {
        panel.keyArmed = false
    }

    func escapePressed() {
        let now = Date()
        if let t = lastEscAt, now.timeIntervalSince(t) < 0.7 {
            lastEscAt = nil
            setCollapsed(true)
        } else {
            lastEscAt = now
        }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        if !voiceActive { panel.makeFirstResponder(inputField) }
    }

    /// The overlay lives as long as at least one skydive-cu MCP server is running;
    /// after MiniMax Code quits (or the plugin is unloaded) it bows out by itself.
    func checkServerLease() {
        let dir = chatCacheDir() + "/servers"
        let fm = FileManager.default
        let items = (try? fm.contentsOfDirectory(atPath: dir)) ?? []
        var alive = false
        for name in items {
            guard let p = Int32(name) else { continue }
            if kill(p, 0) == 0 || errno == EPERM {
                alive = true
            } else {
                try? fm.removeItem(atPath: dir + "/" + name)
            }
        }
        if alive {
            noServerSince = nil
        } else {
            let now = Date()
            if let since = noServerSince {
                if now.timeIntervalSince(since) > 3.0 { NSApp.terminate(nil) }
            } else {
                noServerSince = now
            }
        }
    }

    @objc func overlayReassert() {
        // Never pop up over the lock screen or screensaver; poll() restores it after unlock.
        if isScreenLocked() { return }
        panel.orderFrontRegardless()
        if agentCursorVisible, let ap = agentPanel, ap.isVisible { ap.orderFrontRegardless() }
    }

    func poll() {
        let fm = FileManager.default
        let cc = chatCacheDir()
        // The overlay sits above shielding level, so it must duck out while the screen is locked or asleep.
        if isScreenLocked() {
            if panel.isVisible { panel.orderOut(nil) }
            if let ap = agentPanel, ap.isVisible { ap.orderOut(nil); agentCursorVisible = false }
        } else {
            // Keep both the capsule and the AI cursor pinned to the very top (max window level) on every poll.
            if !panel.isVisible { panel.orderFrontRegardless() } else { panel.orderFrontRegardless() }
            if agentCursorVisible, let ap = agentPanel, ap.isVisible { ap.orderFrontRegardless() }
        }
        // Control flags written by another process (cu_chat open / close):
        if fm.fileExists(atPath: cc + "/chat.expand") {
            try? fm.removeItem(atPath: cc + "/chat.expand")
            if collapsed { setCollapsed(false) }
        }
        if fm.fileExists(atPath: cc + "/chat.collapse") {
            try? fm.removeItem(atPath: cc + "/chat.collapse")
            if !collapsed { setCollapsed(true) }
        }
        if chatRefreshFromDisk() && !collapsed { rebuild(force: false) }
        syncSessionButton()
    }

    func wireKey() -> String {
        let keys = ChatStore.shared.entries.suffix(8).map { $0.key }.joined(separator: "|")
        return keys + "#" + errorText
    }

    func refreshPlaceholder() {
        if voiceActive { applyInputPlaceholder(chatListeningPlaceholder()); return }
        if !errorText.isEmpty {
            applyInputPlaceholder(NSAttributedString(string: errorText, attributes: [
                .foregroundColor: NSColor(srgbRed: 0.80, green: 0.20, blue: 0.16, alpha: 1.0),
                .font: NSFont.systemFont(ofSize: 13.5, weight: .medium),
            ]))
            return
        }
        applyInputPlaceholder(chatDefaultPlaceholder())
    }

    func rebuild(force: Bool) {
        if collapsed { return }
        let key = wireKey()
        if !force && key == renderedKey { return }
        renderedKey = key
        let W = panelWidth
        let entries = Array(ChatStore.shared.entries.suffix(6))
        let built = ChatBubblesView.build(entries: entries, viewWidth: W)
        let bubblesH = built.height
        let H = octoRise + pillHeight + (bubblesH > 0 ? 8 + bubblesH + 6 : 0)
        let cur = panel.frame
        var x = cur.midX - W / 2
        if cur.origin.x == 0 { x = (NSScreen.main?.visibleFrame.midX ?? 720) - W / 2 }
        let oldH = cur.height
        panel.setFrame(NSRect(x: x, y: topY - H, width: W, height: H), display: true)
        pillView.frame = NSRect(x: (W - pillWidth) / 2, y: H - octoRise - pillHeight, width: pillWidth, height: pillHeight)
        octopusView.frame = NSRect(x: (W - octoBox) / 2, y: H - 63, width: octoBox, height: octoBox)
        bubblesView.frame = NSRect(x: 0, y: 6, width: W, height: bubblesH)
        bubblesView.isHidden = bubblesH <= 0
        bubblesView.setItems(built.items)
        if !force && H != oldH, let last = ChatStore.shared.entries.last, last.role == "assistant", last.key != lastAssistantHopKey {
            octopusView.hop()
        }
        if let last = ChatStore.shared.entries.last { lastAssistantHopKey = last.key }
        dotsView.active = (ChatStore.shared.entries.last?.role == "user") || voiceActive
        refreshPlaceholder()
        panel.displayIfNeeded()
    }

    @objc func closeTapped() {
        setCollapsed(true)
    }

    @objc func expandTapped() {
        setCollapsed(false)
    }

    @objc func toggleCollapsed() {
        setCollapsed(!collapsed)
    }

    /// "Close" means collapse, never quit: the daemon keeps running so the capsule orb (and the AI cursor
    /// overlay while the agent works) stays available, and the overlay can always be expanded again.
    func setCollapsed(_ c: Bool) {
        if collapsed == c { return }
        collapsed = c
        let cc = chatCacheDir()
        try? (c ? "collapsed" : "open").write(toFile: cc + "/chat.state", atomically: true, encoding: .utf8)
        if c {
            lastEscAt = nil
            closeButton.isHidden = true
            bubblesView.isHidden = true
            pillView.isHidden = true
            octopusView.isHidden = true
            let cur = panel.frame
            panel.setFrame(NSRect(x: cur.midX - 48, y: cur.maxY - 44, width: 96, height: 44), display: true)
            collapseButton.frame = NSRect(x: 34, y: 8, width: 28, height: 28)
            collapseButton.isHidden = false
            panel.ignoresMouseEvents = true
        } else {
            collapseButton.isHidden = true
            pillView.isHidden = false
            octopusView.isHidden = false
            renderedKey = ""
            rebuild(force: true)
            panel.ignoresMouseEvents = true
        }
        panel.displayIfNeeded()
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            sendCurrent()
            return true
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            escapePressed()
            return true
        }
        return false
    }

    func controlTextDidChange(_ obj: Notification) {
        if !errorText.isEmpty { errorText = ""; refreshPlaceholder() }
    }

    func sendCurrent() {
        sendText(inputField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func sendText(_ text: String) {
        if text.isEmpty || sending { return }
        sending = true
        errorText = ""
        let ok = chatSubmitViaAX(text) || chatSubmitViaForeground(text)
        sending = false
        if ok {
            inputField.stringValue = ""
            octopusView?.hop()
        } else {
            errorText = "没发出去：找不到 MiniMax Code 的输入框，确认应用在运行"
        }
        if !voiceActive && panel.isKeyWindow { panel.makeFirstResponder(inputField) }
        _ = chatRefreshFromDisk()
        rebuild(force: true)
    }

    // MARK: session picker

    func updateSessionButton() {
        guard sessionButton != nil else { return }
        if let manual = chatManualFollowPath() {
            let title = sessionOptions.first(where: { $0.path == manual })?.title ?? "已选会话"
            sessionButton.contentTintColor = NSColor(srgbRed: 0.145, green: 0.39, blue: 0.92, alpha: 1.0)
            sessionButton.toolTip = "正在跟随：\(title)（点击切换）"
        } else {
            sessionButton.contentTintColor = NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.62)
            sessionButton.toolTip = "跟随最新会话（点击选择）"
        }
        sessionButton.needsDisplay = true
    }

    func syncSessionButton() {
        let manual = chatManualFollowPath()
        if !shownFollowInit || manual != shownFollowPath {
            shownFollowInit = true
            shownFollowPath = manual
            updateSessionButton()
        }
    }

    func refreshSessionOptions(completion: (() -> Void)? = nil) {
        if sessionScanning { completion?(); return }
        sessionScanning = true
        DispatchQueue.global(qos: .utility).async {
            let list = ChatSessionScanner.scan()
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.sessionScanning = false
                if !list.isEmpty { self.sessionOptions = list }
                self.sessionScannedAt = Date()
                self.updateSessionButton()
                completion?()
            }
        }
    }

    func sessionMenuTitle(_ raw: String) -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = t.isEmpty ? "未命名会话" : t
        if s.count > 30 { return String(s.prefix(29)) + "…" }
        return s
    }

    @objc func sessionTapped() {
        // Wait for the first scan instead of popping an empty menu; afterwards show the cached list at once.
        if sessionOptions.isEmpty && Date().timeIntervalSince(sessionScannedAt) > 2 {
            refreshSessionOptions { [weak self] in self?.showSessionMenu() }
            return
        }
        showSessionMenu()
        if Date().timeIntervalSince(sessionScannedAt) > 10 { refreshSessionOptions() }
    }

    func showSessionMenu() {
        let menu = NSMenu(title: "跟随会话")
        menu.autoenablesItems = false
        let manual = chatManualFollowPath()
        let latest = NSMenuItem(title: "跟随最新会话", action: #selector(followLatestTapped), keyEquivalent: "")
        latest.target = self
        latest.state = manual == nil ? .on : .off
        menu.addItem(latest)
        menu.addItem(NSMenuItem.separator())
        if sessionOptions.isEmpty {
            let empty = NSMenuItem(title: "暂未找到使用过插件的会话", action: nil, keyEquivalent: "")
            empty.isEnabled = false
            menu.addItem(empty)
        } else {
            for opt in sessionOptions {
                let item = NSMenuItem(title: sessionMenuTitle(opt.title), action: #selector(sessionMenuItemTapped(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = opt.path
                item.state = manual == opt.path ? .on : .off
                item.toolTip = opt.title
                menu.addItem(item)
            }
        }
        if let btn = sessionButton {
            menu.popUp(positioning: nil, at: NSPoint(x: 0, y: btn.bounds.height + 4), in: btn)
        }
    }

    @objc func followLatestTapped() {
        chatSetManualFollowPath(nil)
        applyFollowChange()
    }

    @objc func sessionMenuItemTapped(_ sender: NSMenuItem) {
        guard let p = sender.representedObject as? String else { return }
        chatSetManualFollowPath(p)
        applyFollowChange()
    }

    func applyFollowChange() {
        ChatStore.shared.currentPath = ""
        ChatStore.shared.offset = 0
        ChatStore.shared.entries = []
        _ = chatRefreshFromDisk()
        renderedKey = ""
        rebuild(force: true)
        syncSessionButton()
    }

    // MARK: voice input

    func applyInputPlaceholder(_ attr: NSAttributedString) {
        let cur = inputField.stringValue
        inputField.placeholderAttributedString = attr
        // NSTextField does not reliably redraw a changed placeholder: nudge the cell by reassigning the value.
        inputField.stringValue = cur + " "
        inputField.stringValue = cur
        inputField.needsDisplay = true
        inputField.displayIfNeeded()
        inputField.window?.displayIfNeeded()
    }

    func voiceAppPath() -> String {
        let exe = Bundle.main.executablePath ?? CommandLine.arguments[0]
        return (exe as NSString).deletingLastPathComponent + "/SkydiveVoice.app"
    }

    func voiceRunningApp() -> NSRunningApplication? {
        return NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier == "com.awsl.skydive-cu.voice" }
    }

    @objc func micTapped() {
        if voiceActive {
            stopVoice(cancel: true)
        } else {
            startVoice()
        }
    }

    func startVoice() {
        if voiceActive { return }
        let appPath = voiceAppPath()
        guard FileManager.default.fileExists(atPath: appPath) else {
            errorText = "语音组件还没准备好：先调用一次 cu_doctor 或重新打开小窗"
            rebuild(force: true)
            return
        }
        let events = chatCacheDir() + "/voice-events.jsonl"
        try? FileManager.default.removeItem(atPath: events)
        voiceEventsPath = events
        voiceOffset = 0
        voiceSavedText = inputField.stringValue
        voiceStartedAt = Date()
        voiceGotListening = false
        errorText = ""
        voiceRetried = false
        _ = spawnVoiceApp(events: events)
        voiceActive = true
        panel.makeFirstResponder(nil)
        inputField.stringValue = ""
        setMicActive()
        octopusView?.listening = true
        dotsView?.active = true
        refreshPlaceholder()
        voiceTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { [weak self] _ in
            self?.pollVoice()
        }
    }

    @discardableResult
    func spawnVoiceApp(events: String) -> Bool {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-n", voiceAppPath(), "--args", "voice", "--out", events, "--lang", "zh-CN", "--max", "20"]
        do { try p.run() } catch { return false }
        p.waitUntilExit()
        return p.terminationStatus == 0
    }

    func stopVoice(cancel: Bool) {
        voiceTimer?.invalidate()
        voiceTimer = nil
        if let vapp = voiceRunningApp() { kill(vapp.processIdentifier, SIGTERM) }
        if voiceActive || cancel {
            voiceActive = false
            setMicIdle()
            octopusView?.listening = false
            if cancel { inputField.stringValue = voiceSavedText }
            dotsView?.active = (ChatStore.shared.entries.last?.role == "user")
            refreshPlaceholder()
            if panel.isKeyWindow { panel.makeFirstResponder(inputField) }
        }
    }

    func pollVoice() {
        guard voiceActive else { return }
        if let fh = try? FileHandle(forReadingFrom: URL(fileURLWithPath: voiceEventsPath)) {
            defer { try? fh.close() }
            if let size = try? fh.seekToEnd(), size > voiceOffset {
                try? fh.seek(toOffset: voiceOffset)
                if let data = try? fh.readToEnd(), let nl = data.lastIndex(of: 10) {
                    let chunk = data[data.startIndex...nl]
                    voiceOffset += UInt64(nl - data.startIndex + 1)
                    let text = String(decoding: chunk, as: UTF8.self)
                    for line in text.split(separator: "\n") {
                        if let d = String(line).data(using: .utf8),
                           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                           let type = obj["type"] as? String {
                            handleVoiceEvent(type, obj)
                            if !voiceActive { return }
                        }
                    }
                }
            }
        }
        let elapsed = Date().timeIntervalSince(voiceStartedAt)
        if !voiceGotListening && voiceRunningApp() == nil {
            if elapsed > 2.0 && !voiceRetried {
                voiceRetried = true
                _ = spawnVoiceApp(events: voiceEventsPath)
            } else if elapsed > 8.0 {
                stopVoice(cancel: true)
                errorText = "语音组件没有启动成功（检查 系统设置 → 隐私与安全性 中的语音识别/麦克风权限）"
                rebuild(force: true)
                return
            }
        }
        if !voiceGotListening && elapsed > 120 {
            stopVoice(cancel: true)
            errorText = "语音没有开始：请检查 系统设置 → 隐私与安全性 中的语音识别和麦克风权限（允许「Skydive 语音」）"
            rebuild(force: true)
        } else if voiceGotListening && Date().timeIntervalSince(voiceListeningAt) > 30 {
            stopVoice(cancel: true)
        }
    }

    func handleVoiceEvent(_ type: String, _ obj: [String: Any]) {
        switch type {
        case "listening":
            voiceGotListening = true
            voiceListeningAt = Date()
        case "partial":
            if let t = obj["text"] as? String, !t.isEmpty {
                inputField.stringValue = t
                inputField.needsDisplay = true
            }
        case "final":
            let t = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            stopVoice(cancel: false)
            if !t.isEmpty {
                inputField.stringValue = t
                sendText(t)
            }
        case "error":
            let msg = obj["message"] as? String ?? "语音识别失败"
            stopVoice(cancel: true)
            errorText = msg
            rebuild(force: true)
        case "cancelled":
            stopVoice(cancel: true)
        default:
            break
        }
    }

    func windowDidMove(_ notification: Notification) {
        topY = panel.frame.maxY
    }

    func applicationWillTerminate(_ notification: Notification) {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        timer?.invalidate()
        leaseTimer?.invalidate()
        pointerTimer?.invalidate()
        unregisterChatHotKey()
        agentPanel?.orderOut(nil)
        voiceTimer?.invalidate()
        if let vapp = voiceRunningApp() { kill(vapp.processIdentifier, SIGTERM) }
        try? FileManager.default.removeItem(atPath: chatPidPath())
    }
}

var chatControllerRef: ChatController? = nil

// Global hotkey (Option+Command+S): expand / collapse the floating capsule from anywhere, even when another app is frontmost.
var chatHotKeyRef: EventHotKeyRef? = nil
var chatHotKeyHandlerRef: EventHandlerRef? = nil

func chatHotKeyCallback(_ callRef: EventHandlerCallRef?, _ event: EventRef?, _ userData: UnsafeMutableRawPointer?) -> OSStatus {
    DispatchQueue.main.async {
        chatControllerRef?.toggleCollapsed()
    }
    return noErr
}

func registerChatHotKey() {
    if chatHotKeyRef != nil { return }
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), chatHotKeyCallback, 1, &spec, nil, &chatHotKeyHandlerRef)
    let hotKeyID = EventHotKeyID(signature: OSType(0x534B4456), id: 1) // 'SKDV'
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_S), UInt32(cmdKey | optionKey), hotKeyID, GetApplicationEventTarget(), 0, &chatHotKeyRef)
    if status != noErr { chatHotKeyRef = nil }
}

func unregisterChatHotKey() {
    if let ref = chatHotKeyRef {
        UnregisterEventHotKey(ref)
        chatHotKeyRef = nil
    }
    if let h = chatHotKeyHandlerRef {
        RemoveEventHandler(h)
        chatHotKeyHandlerRef = nil
    }
}

func cmdChat(_ a: Args) {
    let pidPath = chatPidPath()
    if a.bool("daemon") {
        if let pidS = try? String(contentsOfFile: pidPath), let pid = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), pid != getpid(), kill(pid, 0) == 0 {
            emit(["ok": true, "alreadyRunning": true, "pid": Int(pid)])
            return
        }
        try? "\(getpid())".write(toFile: pidPath, atomically: true, encoding: .utf8)
        let app = NSApplication.shared
        let controller = ChatController()
        chatControllerRef = controller
        app.delegate = controller
        app.setActivationPolicy(.accessory)
        app.run()
        return
    }
    if a.bool("expand") || a.bool("close") {
        var running = false
        var pidOut = 0
        if let pidS = try? String(contentsOfFile: pidPath), let pid = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), kill(pid, 0) == 0 {
            running = true
            pidOut = Int(pid)
            let flag = chatCacheDir() + (a.bool("close") ? "/chat.collapse" : "/chat.expand")
            try? Data().write(to: URL(fileURLWithPath: flag))
        }
        emit(["ok": true, "running": running, "collapsed": a.bool("close") && running, "closed": a.bool("close") && running, "pid": pidOut])
        return
    }
    var running = false
    var pidOut = 0
    if let pidS = try? String(contentsOfFile: pidPath), let p = Int32(pidS.trimmingCharacters(in: .whitespacesAndNewlines)), kill(p, 0) == 0 {
        running = true
        pidOut = Int(p)
    }
    let state = (try? String(contentsOfFile: chatCacheDir() + "/chat.state", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "open"
    emit(["ok": true, "running": running, "collapsed": running && state == "collapsed", "pid": pidOut, "session": newestSessionMessagesPath() ?? "", "follow": chatManualFollowPath() ?? ""])
}

// MARK: - Voice recognition helper (runs inside SkydiveVoice.app, own TCC identity)

func chatDefaultPlaceholder() -> NSAttributedString {
    return NSAttributedString(string: "说话或打字…", attributes: [.foregroundColor: NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.5), .font: NSFont.systemFont(ofSize: 14, weight: .medium)])
}

func chatListeningPlaceholder() -> NSAttributedString {
    return NSAttributedString(string: "正在听… 说完自动发送", attributes: [.foregroundColor: NSColor(srgbRed: 0.07, green: 0.14, blue: 0.23, alpha: 0.5), .font: NSFont.systemFont(ofSize: 14, weight: .medium)])
}

func voiceWriteEvent(_ path: String, _ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
          let line = String(data: data, encoding: .utf8) else { return }
    let text = line + "\n"
    if let fh = FileHandle(forWritingAtPath: path) {
        fh.seekToEndOfFile()
        fh.write(text.data(using: .utf8)!)
        try? fh.synchronize()
        fh.closeFile()
    } else {
        try? text.write(toFile: path, atomically: true, encoding: .utf8)
    }
}

final class VoiceRunner {
    let outPath: String
    let lang: String
    let maxSeconds: Double
    let engine = AVAudioEngine()
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var recognizer: SFSpeechRecognizer?
    var lastPartial = ""
    var lastChange = Date()
    var started = Date()
    var finished = false
    var timer: Timer?
    var tapInstalled = false

    init(outPath: String, lang: String, maxSeconds: Double) {
        self.outPath = outPath
        self.lang = lang
        self.maxSeconds = maxSeconds
    }

    func fail(_ code: String, _ msg: String) -> Never {
        voiceWriteEvent(outPath, ["type": "error", "code": code, "message": msg])
        usleep(120_000)
        exit(0)
    }

    func start() {
        started = Date()
        let st = SFSpeechRecognizer.authorizationStatus()
        if st == .notDetermined {
            voiceWriteEvent(outPath, ["type": "authorizing", "what": "speech"])
            SFSpeechRecognizer.requestAuthorization { _ in
                DispatchQueue.main.async { self.afterSpeechAuth() }
            }
        } else {
            afterSpeechAuth()
        }
    }

    func afterSpeechAuth() {
        if finished { return }
        if SFSpeechRecognizer.authorizationStatus() != .authorized {
            fail("speech_denied", "语音识别权限未允许：请在 系统设置 → 隐私与安全性 → 语音识别 中打开「Skydive 语音」")
        }
        let mic = AVCaptureDevice.authorizationStatus(for: .audio)
        if mic == .notDetermined {
            voiceWriteEvent(outPath, ["type": "authorizing", "what": "microphone"])
            AVCaptureDevice.requestAccess(for: .audio) { _ in
                DispatchQueue.main.async { self.afterMicAuth() }
            }
        } else {
            afterMicAuth()
        }
    }

    func afterMicAuth() {
        if finished { return }
        if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            fail("mic_denied", "麦克风权限未允许：请在 系统设置 → 隐私与安全性 → 麦克风 中打开「Skydive 语音」")
        }
        beginRecognition()
    }

    func beginRecognition() {
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: lang)) else {
            fail("no_recognizer", "系统没有 \(lang) 语音识别器")
        }
        if !rec.isAvailable { fail("unavailable", "系统语音识别暂不可用，请稍后再试") }
        recognizer = rec
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.taskHint = .dictation
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        if fmt.sampleRate <= 0 {
            fail("no_input", "找不到可用的麦克风输入设备")
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { [weak self] buffer, _ in
            self?.request?.append(buffer)
        }
        tapInstalled = true
        engine.prepare()
        do { try engine.start() } catch {
            fail("audio_engine", "麦克风启动失败：\(error.localizedDescription)")
        }
        started = Date()
        lastChange = Date()
        voiceWriteEvent(outPath, ["type": "listening"])
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self else { return }
            DispatchQueue.main.async {
                if self.finished { return }
                if let r = result {
                    let text = r.bestTranscription.formattedString
                    if !text.isEmpty && text != self.lastPartial {
                        self.lastPartial = text
                        self.lastChange = Date()
                        voiceWriteEvent(self.outPath, ["type": "partial", "text": text])
                    }
                    if r.isFinal && !text.isEmpty { self.finish(text) }
                }
                if error != nil && !self.finished && !self.lastPartial.isEmpty {
                    self.finish(self.lastPartial)
                }
            }
        }
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
            guard let self = self, !self.finished else { return }
            let now = Date()
            if !self.lastPartial.isEmpty && now.timeIntervalSince(self.lastChange) > 1.6 {
                self.finish(self.lastPartial)
            } else if self.lastPartial.isEmpty && now.timeIntervalSince(self.started) > 9.0 {
                self.cancel("no_speech")
            } else if now.timeIntervalSince(self.started) > self.maxSeconds {
                if !self.lastPartial.isEmpty { self.finish(self.lastPartial) } else { self.cancel("timeout") }
            }
        }
    }

    func tearDown() {
        timer?.invalidate()
        timer = nil
        request?.endAudio()
        task?.cancel()
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        engine.stop()
    }

    func finish(_ text: String) {
        if finished { return }
        finished = true
        tearDown()
        voiceWriteEvent(outPath, ["type": "final", "text": text])
        usleep(150_000)
        exit(0)
    }

    func cancel(_ reason: String) {
        if finished { return }
        finished = true
        tearDown()
        voiceWriteEvent(outPath, ["type": "cancelled", "reason": reason])
        usleep(120_000)
        exit(0)
    }
}

var voiceRunnerRef: VoiceRunner? = nil
var voiceSignalRef: DispatchSourceSignal? = nil

func cmdVoice(_ a: Args) {
    guard let out = a.str("out") else { fail("voice requires --out <events file>") }
    let lang = a.str("lang") ?? "zh-CN"
    let maxS = max(5, min(60, a.int("max") ?? 20))
    let runner = VoiceRunner(outPath: out, lang: lang, maxSeconds: Double(maxS))
    voiceRunnerRef = runner
    signal(SIGTERM, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    src.setEventHandler { runner.cancel("stop") }
    src.resume()
    voiceSignalRef = src
    runner.start()
    RunLoop.main.run()
}

// MARK: - Fast engine (persistent warm ScreenCaptureKit capture + OCR + batch DSL)

struct EngineError: Error { let message: String }

func engineWrite(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
       let s = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
}

func jDbl(_ a: [String: Any], _ k: String) -> Double? {
    if let n = a[k] as? NSNumber { return n.doubleValue }
    if let s = a[k] as? String { return Double(s) }
    return nil
}
func jInt(_ a: [String: Any], _ k: String) -> Int? { return jDbl(a, k).map { Int($0) } }
func jBool(_ a: [String: Any], _ k: String) -> Bool? {
    if let b = a[k] as? Bool { return b }
    if let n = a[k] as? NSNumber { return n.boolValue }
    if let s = a[k] as? String { return s == "true" || s == "1" }
    return nil
}
func jStr(_ a: [String: Any], _ k: String) -> String? {
    if let s = a[k] as? String { return s }
    if let n = a[k] as? NSNumber { return n.stringValue }
    return nil
}

final class EngineCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    struct Disp {
        let id: CGDirectDisplayID
        let screenIndex: Int
        let originX: Double
        let originY: Double
        let ptW: Double
        let ptH: Double
        let scale: Double
        let isMain: Bool
        var stream: SCStream?
        var latest: CVPixelBuffer?
        var seq: UInt64 = 0
        var lastCompleteAt: Double = 0
    }
    let lock = NSLock()
    var displays: [CGDirectDisplayID: Disp] = [:]
    var order: [CGDirectDisplayID] = []
    var mainID: CGDirectDisplayID = 0
    var started = false
    var startError: String? = nil
    let ciContext = CIContext(options: [.useSoftwareRenderer: false, .cacheIntermediates: false])
    let sampleQueue = DispatchQueue(label: "skydivecu.engine.sck", qos: .userInteractive)
    var streamToID: [ObjectIdentifier: CGDirectDisplayID] = [:]
    var excludedPid: pid_t = 0

    static func now() -> Double { return Date().timeIntervalSince1970 }

    func ensureStarted(timeout: Double = 6.0) {
        lock.lock()
        if started { lock.unlock(); return }
        lock.unlock()
        let screens = NSScreen.screens
        let mainH = primaryHeight()
        if screens.isEmpty { startError = "no screens"; return }
        if let s = try? String(contentsOfFile: chatPidPath(), encoding: .utf8), let p = Int32(s.trimmingCharacters(in: .whitespacesAndNewlines)) { excludedPid = p }
        let primary = primaryScreen()
        let sem = DispatchSemaphore(value: 0)
        let boxLock = NSLock()
        var errLocal: String? = nil
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                let excludedApps = content.applications.filter { $0.processID == self.excludedPid }
                for (idx, scr) in screens.enumerated() {
                    guard let num = scr.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
                    let did = CGDirectDisplayID(num.uint32Value)
                    guard let scDisplay = content.displays.first(where: { $0.displayID == did }) else { continue }
                    let f = scr.frame
                    let topY = Double(mainH - (f.origin.y + f.height))
                    let scale = Double(scr.backingScaleFactor)
                    let filter = SCContentFilter(display: scDisplay, excludingApplications: excludedApps, exceptingWindows: [])
                    let cfg = SCStreamConfiguration()
                    cfg.width = Int((Double(f.width) * scale).rounded())
                    cfg.height = Int((Double(f.height) * scale).rounded())
                    cfg.pixelFormat = kCVPixelFormatType_32BGRA
                    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
                    cfg.queueDepth = 3
                    cfg.showsCursor = false
                    cfg.capturesAudio = false
                    let s = SCStream(filter: filter, configuration: cfg, delegate: self)
                    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.sampleQueue)
                    self.lock.lock()
                    self.streamToID[ObjectIdentifier(s)] = did
                    self.displays[did] = Disp(id: did, screenIndex: idx, originX: Double(f.origin.x), originY: topY, ptW: Double(f.width), ptH: Double(f.height), scale: scale, isMain: scr === primary, stream: s)
                    self.order.append(did)
                    if scr === primary { self.mainID = did }
                    self.lock.unlock()
                    try await s.startCapture()
                }
                if self.mainID == 0 { self.mainID = self.order.first ?? 0 }
            } catch {
                errLocal = "\(error)"
            }
            boxLock.lock()
            if let e = errLocal { self.startError = e }
            boxLock.unlock()
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + timeout)
        lock.lock()
        started = true
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid else { return }
        guard let att = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let st = att.first?[.status] as? Int, st == SCFrameStatus.complete.rawValue else { return }
        guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        let sid = ObjectIdentifier(stream)
        lock.lock()
        if let did = streamToID[sid], var d = displays[did] {
            d.latest = pb
            d.seq &+= 1
            d.lastCompleteAt = EngineCapture.now()
            displays[did] = d
        }
        lock.unlock()
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        // leave latest frame; next capture reports the error only if start failed
    }

    func state(_ did: CGDirectDisplayID) -> Disp? {
        lock.lock(); defer { lock.unlock() }
        return displays[did]
    }

    func latestSnapshot(prefer did: CGDirectDisplayID) -> (frame: CVPixelBuffer, seq: UInt64, d: Disp)? {
        lock.lock(); defer { lock.unlock() }
        if let d = displays[did], let f = d.latest { return (f, d.seq, d) }
        for id in order { if let d = displays[id], let f = d.latest { return (f, d.seq, d) } }
        return nil
    }

    func waitForFrame(did: CGDirectDisplayID, timeoutMs: Int) -> (frame: CVPixelBuffer, seq: UInt64, d: Disp)? {
        let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000.0)
        while true {
            if let s = latestSnapshot(prefer: did) { return s }
            if Date() >= deadline { return nil }
            usleep(2000)
        }
    }

    func displayForRect(_ rect: CGRect) -> CGDirectDisplayID {
        lock.lock(); defer { lock.unlock() }
        var best: CGDirectDisplayID? = nil
        var bestArea = 0.0
        for id in order {
            guard let d = displays[id] else { continue }
            let r = CGRect(x: d.originX, y: d.originY, width: d.ptW, height: d.ptH)
            let inter = r.intersection(rect)
            if !inter.isNull && inter.width > 0 && inter.height > 0 {
                let a = Double(inter.width * inter.height)
                if a > bestArea { bestArea = a; best = id }
            }
        }
        return best ?? mainID
    }

    func displayForScreenIndex(_ idx: Int) -> CGDirectDisplayID {
        lock.lock(); defer { lock.unlock() }
        if idx >= 0 { for id in order { if displays[id]?.screenIndex == idx { return id } } }
        return mainID
    }

    static let sigW = 240
    static let sigH = 150

    func signature(_ frame: CVPixelBuffer) -> [UInt8] {
        var buf = [UInt8](repeating: 0, count: EngineCapture.sigW * EngineCapture.sigH)
        let full = CIImage(cvPixelBuffer: frame)
        let sx = CGFloat(EngineCapture.sigW) / full.extent.width
        let sy = CGFloat(EngineCapture.sigH) / full.extent.height
        let scaled = full.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
        ciContext.render(scaled, toBitmap: &buf, rowBytes: EngineCapture.sigW, bounds: CGRect(x: 0, y: 0, width: EngineCapture.sigW, height: EngineCapture.sigH), format: .L8, colorSpace: CGColorSpaceCreateDeviceGray())
        return buf
    }

    static func sigChanged(_ a: [UInt8], _ b: [UInt8], tol: Int = 16, minCells: Int = 3) -> (Bool, Int) {
        let n = min(a.count, b.count)
        var cnt = 0
        for i in 0..<n { if abs(Int(a[i]) - Int(b[i])) > tol { cnt += 1 } }
        return (cnt >= minCells, cnt)
    }

    func currentSignature(_ did: CGDirectDisplayID) -> [UInt8] {
        guard let s = waitForFrame(did: did, timeoutMs: 400) else { return [] }
        return signature(s.frame)
    }

    func waitChangeSig(did: CGDirectDisplayID, baseline: [UInt8], timeoutMs: Int) -> (changed: Bool, waitMs: Int, cells: Int, maxCells: Int) {
        let t0 = Date()
        let deadline = t0.addingTimeInterval(Double(timeoutMs) / 1000.0)
        if baseline.isEmpty { return (false, 0, 0, 0) }
        var maxCells = 0
        while true {
            if let s = latestSnapshot(prefer: did) {
                let sig = signature(s.frame)
                let d = EngineCapture.sigChanged(baseline, sig)
                if d.1 > maxCells { maxCells = d.1 }
                if d.0 { return (true, Int(Date().timeIntervalSince(t0) * 1000), d.1, maxCells) }
            }
            if Date() >= deadline { return (false, Int(Date().timeIntervalSince(t0) * 1000), 0, maxCells) }
            usleep(12_000)
        }
    }

    func waitStableSig(did: CGDirectDisplayID, quietMs: Int, timeoutMs: Int) -> (ms: Int, frames: Int) {
        let t0 = Date()
        let deadline = t0.addingTimeInterval(Double(timeoutMs) / 1000.0)
        guard let first = latestSnapshot(prefer: did) else { return (0, 0) }
        var prev = signature(first.frame)
        var lastChange = Date()
        var changes = 0
        while true {
            usleep(14_000)
            if let s = latestSnapshot(prefer: did) {
                let sig = signature(s.frame)
                if EngineCapture.sigChanged(prev, sig).0 {
                    prev = sig
                    lastChange = Date()
                    changes += 1
                }
            }
            if Date().timeIntervalSince(lastChange) * 1000.0 >= Double(quietMs) { break }
            if Date() >= deadline { break }
        }
        return (Int(Date().timeIntervalSince(t0) * 1000), changes)
    }

    func waitSeqAdvance(did: CGDirectDisplayID, after: UInt64, timeoutMs: Int) -> (changed: Bool, seq: UInt64, waitMs: Int) {
        let t0 = Date()
        let deadline = t0.addingTimeInterval(Double(timeoutMs) / 1000.0)
        while true {
            if let d = state(did) ?? state(mainID), d.seq > after {
                return (true, d.seq, Int(Date().timeIntervalSince(t0) * 1000))
            }
            if Date() >= deadline {
                return (false, (state(did) ?? state(mainID))?.seq ?? after, Int(Date().timeIntervalSince(t0) * 1000))
            }
            usleep(1500)
        }
    }

    func waitStable(did: CGDirectDisplayID, quietMs: Int, timeoutMs: Int) -> (seq: UInt64, ms: Int, frames: Int) {
        let t0 = Date()
        let deadline = t0.addingTimeInterval(Double(timeoutMs) / 1000.0)
        var lastSeen: UInt64 = (state(did) ?? state(mainID))?.seq ?? 0
        var frames = 0
        while true {
            guard let d = state(did) ?? state(mainID) else { return (0, 0, 0) }
            if d.seq != lastSeen { lastSeen = d.seq; frames += 1 }
            let quietFor = (EngineCapture.now() - d.lastCompleteAt) * 1000.0
            if quietFor >= Double(quietMs) { return (d.seq, Int(Date().timeIntervalSince(t0) * 1000), frames) }
            if Date() >= deadline { return (d.seq, Int(Date().timeIntervalSince(t0) * 1000), frames) }
            usleep(1500)
        }
    }

    func currentSeq(_ did: CGDirectDisplayID) -> UInt64 {
        return (state(did) ?? state(mainID))?.seq ?? 0
    }
}

// MARK: engine shot

func engineJPEGWrite(_ cg: CGImage, quality: Double, to path: String) -> Bool {
    let url = URL(fileURLWithPath: path)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(dest)
}

func engineResolveWindowRect(_ args: [String: Any]) throws -> (rect: CGRect, winMeta: [String: Any]) {
    if let wid = jInt(args, "window_id"), let hit = windowInfoById(wid) {
        let x = hit["x"] as? Double ?? 0, y = hit["y"] as? Double ?? 0
        let w = hit["width"] as? Double ?? 0, h = hit["height"] as? Double ?? 0
        if w < 1 || h < 1 { throw EngineError(message: "window \(wid) has empty bounds") }
        return (CGRect(x: x, y: y, width: w, height: h), hit)
    }
    var appArg = Args([])
    var values: [String: String] = [:]
    if let app = jStr(args, "app") { values["app"] = app }
    if let pid = jInt(args, "pid") { values["pid"] = String(pid) }
    if values.isEmpty {
        if let fm = frontmostApp() { values["pid"] = String(fm.processIdentifier) }
    }
    appArg = Args(["--x"])
    _ = appArg
    // build a tiny Args-compatible lookup by direct search
    let appName = jStr(args, "app"), pidNum = jInt(args, "pid")
    var target: NSRunningApplication? = nil
    if let pid = pidNum {
        target = runningApps().first { Int($0.processIdentifier) == pid } ?? NSRunningApplication(processIdentifier: pid_t(pid))
    } else if let name = appName {
        let low = name.lowercased()
        target = runningApps().first { ($0.localizedName ?? "").lowercased() == low } ?? runningApps().first { ($0.localizedName ?? "").lowercased().contains(low) } ?? runningApps().first { ($0.bundleIdentifier ?? "").lowercased().contains(low) }
    }
    guard let app = target else { throw EngineError(message: "app not found: \(appName ?? "(frontmost)")") }
    let pid = Int(app.processIdentifier)
    var wins = windowInfos(all: false, pidFilter: pid)
    if wins.isEmpty {
        let fm = frontmostApp()
        if fm?.processIdentifier == app.processIdentifier { wins = windowInfos(all: false, pidFilter: pid) }
    }
    guard let w = wins.first, let wid = w["id"] as? Int else { throw EngineError(message: "no visible window for \(app.localizedName ?? "app")") }
    let x = w["x"] as? Double ?? 0, y = w["y"] as? Double ?? 0
    let ww = w["width"] as? Double ?? 0, hh = w["height"] as? Double ?? 0
    _ = wid
    if ww < 1 || hh < 1 { throw EngineError(message: "window has empty bounds") }
    return (CGRect(x: x, y: y, width: ww, height: hh), w)
}

func engineShotRequest(_ cap: EngineCapture, args: [String: Any]) throws -> [String: Any] {
    cap.ensureStarted()
    if let e = cap.startError { throw EngineError(message: "warm capture unavailable: \(e)") }
    guard let outPath = jStr(args, "out") else { throw EngineError(message: "shot requires out path") }
    let maxSide = max(200, min(2800, jInt(args, "max_side") ?? 1400))
    let quality = max(0.3, min(0.95, jDbl(args, "quality") ?? 0.8))
    let grid = jBool(args, "grid") ?? false
    let scope = jStr(args, "scope") ?? "desktop"
    var kind = scope
    var rect = CGRect.zero
    var winMeta: [String: Any]? = nil
    var did: CGDirectDisplayID = cap.mainID
    if scope == "window" {
        let (r, wm) = try engineResolveWindowRect(args)
        rect = r
        winMeta = wm
        did = cap.displayForRect(r)
    } else if scope == "region" {
        var rx = 0.0, ry = 0.0, rw = 0.0, rh = 0.0
        if let reg = args["region"] as? [String: Any] {
            rx = jDbl(reg, "x") ?? 0; ry = jDbl(reg, "y") ?? 0; rw = jDbl(reg, "width") ?? 0; rh = jDbl(reg, "height") ?? 0
        } else if let s = jStr(args, "region") {
            let parts = s.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            if parts.count == 4 { rx = parts[0]; ry = parts[1]; rw = parts[2]; rh = parts[3] }
        }
        if rw < 1 || rh < 1 { throw EngineError(message: "region must be x,y,w,h in screen points") }
        rect = CGRect(x: rx, y: ry, width: rw, height: rh)
        did = cap.displayForRect(rect)
    } else {
        let idx = jInt(args, "screen") ?? -1
        did = cap.displayForScreenIndex(idx)
        kind = "desktop"
    }
    guard let snap = cap.waitForFrame(did: did, timeoutMs: 3500), let d = cap.state(did) else {
        throw EngineError(message: "no frame available from display (warm capture not ready)")
    }
    if scope == "desktop" {
        rect = CGRect(x: d.originX, y: d.originY, width: d.ptW, height: d.ptH)
    }
    let frameCI = CIImage(cvPixelBuffer: snap.frame)
    let fw = frameCI.extent.width, fh = frameCI.extent.height
    let scaleX = fw / CGFloat(d.ptW), scaleY = fh / CGFloat(d.ptH)
    var pxRect = CGRect(x: (CGFloat(rect.origin.x - CGFloat(d.originX)) * scaleX).rounded(),
                        y: (CGFloat(rect.origin.y - CGFloat(d.originY)) * scaleY).rounded(),
                        width: (CGFloat(rect.width) * scaleX).rounded(),
                        height: (CGFloat(rect.height) * scaleY).rounded())
    let bounds = CGRect(x: 0, y: 0, width: fw, height: fh)
    pxRect = pxRect.intersection(bounds)
    if pxRect.isNull || pxRect.width < 1 || pxRect.height < 1 { throw EngineError(message: "capture region is outside the display") }
    let originX = Double(d.originX) + Double(pxRect.origin.x) / Double(scaleX)
    let originY = Double(d.originY) + Double(pxRect.origin.y) / Double(scaleY)
    let widthPt = Double(pxRect.width) / Double(scaleX)
    let heightPt = Double(pxRect.height) / Double(scaleY)
    let rawW = Int(pxRect.width), rawH = Int(pxRect.height)
    let factor = min(1.0, Double(maxSide) / Double(max(rawW, rawH)))
    let finalW = max(1, Int((Double(rawW) * factor).rounded()))
    let finalH = max(1, Int((Double(rawH) * factor).rounded()))
    var ci = frameCI.cropped(to: pxRect)
    if finalW != rawW || finalH != rawH {
        let sx = CGFloat(finalW) / ci.extent.width, sy = CGFloat(finalH) / ci.extent.height
        ci = ci.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
    }
    guard var cg = cap.ciContext.createCGImage(ci, from: ci.extent) else { throw EngineError(message: "image crop failed") }
    if cg.width != finalW || cg.height != finalH {
        if let scaled = resizeImage(cg, width: finalW, height: finalH) { cg = scaled }
    }
    if grid, let g = drawGrid(cg) { cg = g }
    guard engineJPEGWrite(cg, quality: quality, to: outPath) else { throw EngineError(message: "failed to write JPEG") }
    let cursor = currentMouse()
    var meta: [String: Any] = [
        "ok": true, "kind": kind, "path": outPath,
        "image_width": cg.width, "image_height": cg.height,
        "raw_width": rawW, "raw_height": rawH,
        "origin_x": originX, "origin_y": originY,
        "width_pt": widthPt, "height_pt": heightPt,
        "px_per_pt_x": Double(cg.width) / widthPt,
        "px_per_pt_y": Double(cg.height) / heightPt,
        "grid": grid,
        "cursor_pt": [Double(cursor.x), Double(cursor.y)],
        "frontmost": frontmostDict(),
        "shot_id": snap.seq,
    ]
    if let w = winMeta { meta["window"] = w }
    return meta
}

// MARK: engine actions

func engineRequireUnlocked() throws {
    if isScreenLocked() { throw EngineError(message: "The screen is locked or the screen saver is active, so the Mac refuses screenshots and input. Ask the user to unlock the Mac, then try again.") }
}


// MARK: - Background (PID-routed) input: the AI's own cursor, the user's pointer stays untouched

final class SkyLightBridge {
    static let shared = SkyLightBridge()
    typealias PostToPidFn = @convention(c) (pid_t, CGEvent) -> Void
    typealias SetIntFn = @convention(c) (CGEvent, UInt32, Int64) -> Void
    typealias SetWinLocFn = @convention(c) (CGEvent, CGPoint) -> Void
    let postToPidFn: PostToPidFn?
    let setIntFn: SetIntFn?
    let setWinLocFn: SetWinLocFn?
    let available: Bool
    private init() {
        let handle = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)
        func sym<T>(_ name: String) -> T? {
            guard let h = handle, let p = dlsym(h, name) else { return nil }
            return unsafeBitCast(p, to: T.self)
        }
        postToPidFn = sym("SLEventPostToPid")
        setIntFn = sym("SLEventSetIntegerValueField")
        setWinLocFn = sym("CGEventSetWindowLocation")
        available = postToPidFn != nil && setIntFn != nil && setWinLocFn != nil
    }
}

struct BgTarget {
    let pid: pid_t
    let wid: Int64
    let bounds: CGRect
    let owner: String
    let layer: Int
    func local(_ x: Double, _ y: Double) -> CGPoint {
        return CGPoint(x: x - Double(bounds.minX), y: y - Double(bounds.minY))
    }
}

var engBgTarget: BgTarget? = nil
var engBgPoint: CGPoint? = nil

func chatPidSet() -> Set<pid_t> {
    var s = Set<pid_t>()
    s.insert(getpid())
    if let raw = try? String(contentsOfFile: chatPidPath(), encoding: .utf8), let p = Int32(raw.trimmingCharacters(in: .whitespacesAndNewlines)) {
        s.insert(p)
    }
    return s
}

/// Frontmost ordinary app window under a screen point (ignores our own overlay windows and system UI).
func bgTargetAt(_ x: Double, _ y: Double) -> BgTarget? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return nil }
    let skip = chatPidSet()
    let pt = CGPoint(x: x, y: y)
    for w in list {
        guard let op = w[kCGWindowOwnerPID as String] as? Int, op > 0 else { continue }
        let pid = pid_t(op)
        if skip.contains(pid) { continue }
        guard let layer = w[kCGWindowLayer as String] as? Int, layer >= 0 else { continue }
        guard let b = w[kCGWindowBounds as String] as? [String: Any],
              let bx = b["X"] as? Double, let by = b["Y"] as? Double,
              let bw = b["Width"] as? Double, let bh = b["Height"] as? Double, bw >= 2, bh >= 2 else { continue }
        let rect = CGRect(x: bx, y: by, width: bw, height: bh)
        if !rect.contains(pt) { continue }
        guard let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular else { continue }
        guard let wn = w[kCGWindowNumber as String] as? Int else { continue }
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        return BgTarget(pid: pid, wid: Int64(wn), bounds: rect, owner: owner, layer: layer)
    }
    return nil
}

func bgSource() -> CGEventSource? {
    guard let s = CGEventSource(stateID: .hidSystemState) else { return nil }
    s.localEventsSuppressionInterval = 0
    return s
}

func bgGestureId() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1_000_000) & 0x7fff_ffff
}

/// Stamp the window-routing fields a real WindowServer click carries (window number fields 51/91/92,
/// click state, button, subtype, gesture id, target pid, phase) plus the window-local point.
func bgStamp(_ e: CGEvent, _ t: BgTarget, local: CGPoint, clickState: Int64 = 0, button: Int64 = 0, subtype: Int64 = 3, phase: Int64 = 0, gesture: Int64) {
    let b = SkyLightBridge.shared
    _ = b.setWinLocFn?(e, local)
    let fields: [(UInt32, Int64)] = [(51, t.wid), (91, t.wid), (92, t.wid), (1, clickState), (3, button), (7, subtype), (58, gesture), (40, Int64(t.pid)), (0, phase)]
    for (f, v) in fields { _ = b.setIntFn?(e, f, v) }
}

func bgPost(_ e: CGEvent, pid: pid_t) {
    if let fn = SkyLightBridge.shared.postToPidFn { fn(pid, e) } else { e.postToPid(pid) }
}

func bgButtonNumber(_ button: String) -> Int64 {
    switch button.lowercased() {
    case "right": return 1
    case "middle", "center": return 2
    default: return 0
    }
}

/// A full background left click: leading move, off-screen activation primer (unfocused AppKit / WebKit /
/// Chromium windows otherwise swallow the first click), then down/up pairs at the target.
func bgClick(_ t: BgTarget, x: Double, y: Double, button: String, count: Int, mods: String?, duration: Int) -> Bool {
    guard let src = bgSource() else { return false }
    let flags = modFlags(mods)
    let btn = mouseButtonInfo(button)
    let bnum = bgButtonNumber(button)
    let isLeft = bnum == 0
    let gesture = bgGestureId()
    let pt = CGPoint(x: x, y: y)
    let loc = t.local(x, y)
    if let m = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        m.flags = []
        bgStamp(m, t, local: loc, clickState: 0, button: 0, subtype: 3, phase: 2, gesture: gesture)
        bgPost(m, pid: t.pid)
    }
    usleep(15_000)
    if isLeft {
        let off = CGPoint(x: -1, y: -1)
        let offLoc = CGPoint(x: -10_000, y: -10_000)
        if let d = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: off, mouseButton: .left) {
            d.flags = []
            bgStamp(d, t, local: offLoc, clickState: 1, button: 0, subtype: 3, phase: 1, gesture: gesture)
            bgPost(d, pid: t.pid)
        }
        usleep(1_500)
        if let u = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: off, mouseButton: .left) {
            u.flags = []
            bgStamp(u, t, local: offLoc, clickState: 1, button: 0, subtype: 3, phase: 2, gesture: gesture)
            bgPost(u, pid: t.pid)
        }
        usleep(100_000)
    }
    let c = max(1, min(3, count))
    for i in 1...c {
        if let d = CGEvent(mouseEventSource: src, mouseType: btn.1, mouseCursorPosition: pt, mouseButton: btn.0) {
            d.flags = flags
            bgStamp(d, t, local: loc, clickState: Int64(i), button: bnum, subtype: 3, phase: isLeft ? 3 : 0, gesture: gesture)
            bgPost(d, pid: t.pid)
        }
        usleep(48_000)
        if let u = CGEvent(mouseEventSource: src, mouseType: btn.2, mouseCursorPosition: pt, mouseButton: btn.0) {
            u.flags = flags
            bgStamp(u, t, local: loc, clickState: Int64(i), button: bnum, subtype: 3, phase: isLeft ? 3 : 0, gesture: gesture)
            bgPost(u, pid: t.pid)
        }
        if i < c { usleep(80_000) }
    }
    return true
}

func bgMove(_ t: BgTarget, x: Double, y: Double) -> Bool {
    guard let src = bgSource() else { return false }
    guard let m = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left) else { return false }
    m.flags = []
    bgStamp(m, t, local: t.local(x, y), clickState: 0, button: 0, subtype: 3, phase: 2, gesture: bgGestureId())
    bgPost(m, pid: t.pid)
    return true
}

func bgDrag(_ t: BgTarget, x1: Double, y1: Double, x2: Double, y2: Double, button: String, duration: Int, mods: String?) -> Bool {
    guard let src = bgSource() else { return false }
    let flags = modFlags(mods)
    let btn = mouseButtonInfo(button)
    let bnum = bgButtonNumber(button)
    let isLeft = bnum == 0
    let gesture = bgGestureId()
    let p1 = CGPoint(x: x1, y: y1)
    let p2 = CGPoint(x: x2, y: y2)
    if let m = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p1, mouseButton: .left) {
        m.flags = []
        bgStamp(m, t, local: t.local(x1, y1), clickState: 0, button: 0, subtype: 3, phase: 2, gesture: gesture)
        bgPost(m, pid: t.pid)
    }
    usleep(15_000)
    if isLeft {
        let off = CGPoint(x: -1, y: -1)
        let offLoc = CGPoint(x: -10_000, y: -10_000)
        if let d = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: off, mouseButton: .left) {
            d.flags = []
            bgStamp(d, t, local: offLoc, clickState: 1, button: 0, subtype: 3, phase: 1, gesture: gesture)
            bgPost(d, pid: t.pid)
        }
        usleep(1_500)
        if let u = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: off, mouseButton: .left) {
            u.flags = []
            bgStamp(u, t, local: offLoc, clickState: 1, button: 0, subtype: 3, phase: 2, gesture: gesture)
            bgPost(u, pid: t.pid)
        }
        usleep(100_000)
    }
    if let d = CGEvent(mouseEventSource: src, mouseType: btn.1, mouseCursorPosition: p1, mouseButton: btn.0) {
        d.flags = flags
        bgStamp(d, t, local: t.local(x1, y1), clickState: 1, button: bnum, subtype: 0, phase: 3, gesture: gesture)
        bgPost(d, pid: t.pid)
    }
    usleep(35_000)
    let dur = max(60, duration)
    let steps = max(4, min(60, dur / 10))
    for i in 1...steps {
        let f = Double(i) / Double(steps)
        let px = x1 + (x2 - x1) * f, py = y1 + (y2 - y1) * f
        if let e = CGEvent(mouseEventSource: src, mouseType: btn.3, mouseCursorPosition: CGPoint(x: px, y: py), mouseButton: btn.0) {
            e.flags = flags
            bgStamp(e, t, local: t.local(px, py), clickState: 1, button: bnum, subtype: 0, phase: 3, gesture: gesture)
            bgPost(e, pid: t.pid)
        }
        usleep(useconds_t(max(1000, dur / steps * 1000)))
    }
    usleep(30_000)
    if let u = CGEvent(mouseEventSource: src, mouseType: btn.2, mouseCursorPosition: p2, mouseButton: btn.0) {
        u.flags = flags
        bgStamp(u, t, local: t.local(x2, y2), clickState: 1, button: bnum, subtype: 0, phase: 3, gesture: gesture)
        bgPost(u, pid: t.pid)
    }
    usleep(90_000)
    return true
}

func bgScroll(_ t: BgTarget, x: Double, y: Double, amount: Int, hamount: Int) -> Bool {
    guard let src = bgSource() else { return false }
    let gesture = bgGestureId()
    let loc = t.local(x, y)
    var remV = amount, remH = hamount
    let chunk = 6
    while remV != 0 || remH != 0 {
        let sv = remV == 0 ? 0 : (remV > 0 ? min(chunk, remV) : max(-chunk, remV))
        let sh = remH == 0 ? 0 : (remH > 0 ? min(chunk, remH) : max(-chunk, remH))
        let cnt = sh != 0 ? 2 : 1
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: UInt32(cnt), wheel1: Int32(sv), wheel2: Int32(sh), wheel3: 0) {
            e.location = CGPoint(x: x, y: y)
            let b = SkyLightBridge.shared
            _ = b.setWinLocFn?(e, loc)
            for (f, v): (UInt32, Int64) in [(51, t.wid), (91, t.wid), (92, t.wid), (58, gesture), (40, Int64(t.pid))] {
                _ = b.setIntFn?(e, f, v)
            }
            bgPost(e, pid: t.pid)
        }
        remV -= sv
        remH -= sh
        usleep(6_000)
    }
    return true
}

/// Background typing: Unicode payload keyboard events posted straight to the target pid; newlines and tabs
/// go as real Return/Tab keys. Whatever the user is typing elsewhere is untouched and the clipboard is not used.
func bgTypeUnicode(pid: pid_t, text: String, delayMs: Int) -> Bool {
    guard let src = bgSource() else { return false }
    let gap = useconds_t(max(1, min(40, delayMs)) * 1000)
    func send(_ code: CGKeyCode, down: Bool, payload: String?) {
        guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { return }
        if let p = payload {
            let units = Array(p.utf16)
            units.withUnsafeBufferPointer { buf in
                if let base = buf.baseAddress { e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: base) }
            }
        }
        e.flags = []
        bgPost(e, pid: pid)
    }
    var chunk = ""
    var units = 0
    func flush() {
        if chunk.isEmpty { return }
        send(0, down: true, payload: chunk)
        usleep(gap)
        send(0, down: false, payload: chunk)
        usleep(gap)
        chunk = ""
        units = 0
    }
    for ch in text {
        if ch == "\n" || ch == "\r" {
            flush()
            send(36, down: true, payload: nil)
            usleep(gap)
            send(36, down: false, payload: nil)
            usleep(gap)
            continue
        }
        if ch == "\t" {
            flush()
            send(48, down: true, payload: nil)
            usleep(gap)
            send(48, down: false, payload: nil)
            usleep(gap)
            continue
        }
        let u = String(ch).utf16.count
        if units + u > 16 { flush() }
        chunk.append(ch)
        units += u
    }
    flush()
    return true
}

func bgKey(pid: pid_t, code: Int, flags: CGEventFlags, down: Bool) -> Bool {
    guard let src = bgSource(), let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: down) else { return false }
    e.flags = flags
    bgPost(e, pid: pid)
    return true
}

// AI-cursor / target state shared with the floating overlay (and cu_activate)
func agentCursorPath() -> String { return chatCacheDir() + "/agent-cursor.json" }
func agentTargetPath() -> String { return chatCacheDir() + "/agent-target.json" }
func writeJSONAtomic(_ path: String, _ obj: [String: Any]) {
    guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
    let tmp = path + "\(getpid()).tmp"
    try? d.write(to: URL(fileURLWithPath: tmp))
    _ = tmp.withCString { o in path.withCString { n in Darwin.rename(o, n) } }
}
func emitAgentCursor(x: Double, y: Double, kind: String, pid: pid_t = 0) {
    writeJSONAtomic(agentCursorPath(), ["x": x, "y": y, "kind": kind, "ts": Date().timeIntervalSince1970, "pid": Int(pid)])
}
func writeAgentTarget(pid: pid_t) {
    writeJSONAtomic(agentTargetPath(), ["pid": Int(pid), "ts": Date().timeIntervalSince1970])
}
func readAgentTarget() -> pid_t? {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: agentTargetPath())),
          let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
          let pid = obj["pid"] as? Int, pid > 0,
          let ts = obj["ts"] as? Double, Date().timeIntervalSince1970 - ts < 45 else { return nil }
    return pid_t(pid)
}
func keyTargetPid() -> pid_t {
    if let p = readAgentTarget(), NSRunningApplication(processIdentifier: p) != nil { return p }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
}

/// Background delivery was requested (the default) but there is no eligible app window under the point.
/// Never silently fall back to moving the user's real pointer — report it so the caller can retry with foreground:true.
func bgFail(_ x: Double, _ y: Double, _ msg: String? = nil) -> [String: Any] {
    return ["x": x, "y": y, "delivery": "failed", "message": msg ?? "background input has no eligible app window at screen (\(Int(x)), \(Int(y))) (desktop, menu bar, system UI or non-regular app), or the SkyLight bridge is unavailable. Retry with foreground:true to drive the real system pointer there."]
}

func engClick(x: Double, y: Double, button: String, count: Int, mods: String?, duration: Int, foreground: Bool = false) -> [String: Any] {
    let target = CGPoint(x: x, y: y)
    let c = max(1, min(3, count))
    if !foreground {
        if SkyLightBridge.shared.available, let tw = bgTargetAt(x, y), bgClick(tw, x: x, y: y, button: button, count: c, mods: mods, duration: duration) {
            engBgTarget = tw
            engBgPoint = target
            writeAgentTarget(pid: tw.pid)
            emitAgentCursor(x: x, y: y, kind: "click", pid: tw.pid)
            return ["x": Double(target.x), "y": Double(target.y), "button": button, "count": c, "delivery": "background", "pid": Int(tw.pid), "window": Int(tw.wid)]
        }
        return bgFail(x, y)
    }
    let btn = mouseButtonInfo(button)
    let flags = modFlags(mods)
    let start = currentMouse()
    let steps = duration <= 0 ? 1 : max(2, min(40, duration / 4))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t)
        postMouse(.mouseMoved, at: p, button: .left)
        if steps > 1 && duration > 0 { usleep(useconds_t(max(1000, duration / steps * 1000))) }
    }
    usleep(12_000)
    for i in 1...c {
        postMouse(btn.1, at: target, button: btn.0, clickState: Int64(i), flags: flags)
        usleep(16_000)
        postMouse(btn.2, at: target, button: btn.0, clickState: Int64(i), flags: flags)
        if i < c { usleep(45_000) }
    }
    if let fm = NSWorkspace.shared.frontmostApplication { writeAgentTarget(pid: fm.processIdentifier) }
    emitAgentCursor(x: x, y: y, kind: "click")
    return ["x": Double(target.x), "y": Double(target.y), "button": button, "count": c, "delivery": "foreground"]
}

func engMove(x: Double, y: Double, duration: Int, foreground: Bool = false) -> [String: Any] {
    let target = CGPoint(x: x, y: y)
    if !foreground {
        if SkyLightBridge.shared.available, let tw = bgTargetAt(x, y), bgMove(tw, x: x, y: y) {
            engBgTarget = tw
            engBgPoint = target
            emitAgentCursor(x: x, y: y, kind: "move", pid: tw.pid)
            return ["x": Double(target.x), "y": Double(target.y), "delivery": "background", "pid": Int(tw.pid), "window": Int(tw.wid)]
        }
        return bgFail(x, y)
    }
    let start = currentMouse()
    let steps = duration <= 0 ? 1 : max(2, min(40, duration / 4))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t)
        postMouse(.mouseMoved, at: p, button: .left)
        if steps > 1 && duration > 0 { usleep(useconds_t(max(1000, duration / steps * 1000))) }
    }
    emitAgentCursor(x: x, y: y, kind: "move")
    return ["x": Double(target.x), "y": Double(target.y), "delivery": "foreground"]
}

func engDrag(x1: Double, y1: Double, x2: Double, y2: Double, button: String, duration: Int, mods: String?, foreground: Bool = false) -> [String: Any] {
    let p1 = CGPoint(x: x1, y: y1), p2 = CGPoint(x: x2, y: y2)
    let dur = max(60, duration)
    if !foreground {
        if SkyLightBridge.shared.available, let tw = bgTargetAt(x1, y1), bgDrag(tw, x1: x1, y1: y1, x2: x2, y2: y2, button: button, duration: dur, mods: mods) {
            engBgTarget = tw
            engBgPoint = p2
            writeAgentTarget(pid: tw.pid)
            emitAgentCursor(x: x2, y: y2, kind: "drag", pid: tw.pid)
            return ["from": [Double(p1.x), Double(p1.y)], "to": [Double(p2.x), Double(p2.y)], "delivery": "background", "pid": Int(tw.pid), "window": Int(tw.wid)]
        }
        var r = bgFail(x1, y1)
        r["from"] = [Double(p1.x), Double(p1.y)]; r["to"] = [Double(p2.x), Double(p2.y)]
        return r
    }
    let btn = mouseButtonInfo(button)
    let flags = modFlags(mods)
    let start = currentMouse()
    let mv = 6
    for i in 1...mv {
        let t = Double(i) / Double(mv)
        postMouse(.mouseMoved, at: CGPoint(x: start.x + (p1.x - start.x) * t, y: start.y + (p1.y - start.y) * t), button: .left)
    }
    usleep(14_000)
    postMouse(btn.1, at: p1, button: btn.0, clickState: 1, flags: flags)
    usleep(45_000)
    let steps = max(4, min(70, dur / 9))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t)
        postMouse(btn.3, at: p, button: btn.0, flags: flags)
        usleep(useconds_t(max(1000, dur / steps * 1000)))
    }
    usleep(25_000)
    postMouse(btn.2, at: p2, button: btn.0, clickState: 1, flags: flags)
    emitAgentCursor(x: x2, y: y2, kind: "drag")
    return ["from": [Double(p1.x), Double(p1.y)], "to": [Double(p2.x), Double(p2.y)], "delivery": "foreground"]
}

func engScroll(amount: Int, hamount: Int, x: Double?, y: Double?, foreground: Bool = false) -> [String: Any] {
    if !foreground {
        if SkyLightBridge.shared.available {
            if let xx = x, let yy = y {
                if let tw = bgTargetAt(xx, yy), bgScroll(tw, x: xx, y: yy, amount: amount, hamount: hamount) {
                    engBgTarget = tw
                    engBgPoint = CGPoint(x: xx, y: yy)
                    writeAgentTarget(pid: tw.pid)
                    emitAgentCursor(x: xx, y: yy, kind: "scroll", pid: tw.pid)
                    return ["amount": amount, "hamount": hamount, "delivery": "background", "pid": Int(tw.pid), "window": Int(tw.wid)]
                }
                return bgFail(xx, yy)
            } else if let tw = engBgTarget, let pt = engBgPoint, bgScroll(tw, x: Double(pt.x), y: Double(pt.y), amount: amount, hamount: hamount) {
                emitAgentCursor(x: Double(pt.x), y: Double(pt.y), kind: "scroll", pid: tw.pid)
                return ["amount": amount, "hamount": hamount, "delivery": "background", "pid": Int(tw.pid), "window": Int(tw.wid)]
            }
        }
        return bgFail(0, 0, "no background scroll target: pass x/y (screen points) over the window to scroll, or click it first, or pass foreground:true to scroll at the real pointer.")
    }
    if let xx = x, let yy = y {
        postMouse(.mouseMoved, at: CGPoint(x: xx, y: yy), button: .left)
        usleep(10_000)
    }
    let src = CGEventSource(stateID: .hidSystemState)
    var remV = amount, remH = hamount
    let chunk = 6
    while remV != 0 || remH != 0 {
        let sv = remV == 0 ? 0 : (remV > 0 ? min(chunk, remV) : max(-chunk, remV))
        let sh = remH == 0 ? 0 : (remH > 0 ? min(chunk, remH) : max(-chunk, remH))
        let cnt = sh != 0 ? 2 : 1
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: UInt32(cnt), wheel1: Int32(sv), wheel2: Int32(sh), wheel3: 0) {
            if let xx = x, let yy = y { e.location = CGPoint(x: xx, y: yy) }
            e.post(tap: .cghidEventTap)
        }
        remV -= sv
        remH -= sh
        usleep(6_000)
    }
    let cm = currentMouse()
    emitAgentCursor(x: x ?? Double(cm.x), y: y ?? Double(cm.y), kind: "scroll")
    return ["amount": amount, "hamount": hamount, "delivery": "foreground"]
}

func engType(text: String, method: String, delayMs: Int, foreground: Bool = false) -> [String: Any] {
    if !foreground {
        let pid = SkyLightBridge.shared.available ? keyTargetPid() : 0
        if pid > 0 {
            _ = bgTypeUnicode(pid: pid, text: text, delayMs: max(1, min(40, delayMs)))
            if let pt = engBgPoint { emitAgentCursor(x: Double(pt.x), y: Double(pt.y), kind: "type", pid: pid) }
            return ["method": "unicode", "characters": text.count, "delivery": "background", "pid": Int(pid)]
        }
        return ["method": "none", "characters": 0, "delivery": "failed", "message": "no target app for background typing: click the field first (cu_click), or pass foreground:true to type into the frontmost app."]
    }
    var used = method.lowercased()
    if used == "auto" {
        let hasNonASCII = text.unicodeScalars.contains { $0.value > 127 }
        used = (text.count > 60 || text.contains("\n") || hasNonASCII) ? "paste" : "unicode"
    }
    if used == "paste" { _ = pasteText(text) } else { typeUnicode(text, delayMs: delayMs) }
    if let pt = engBgPoint { emitAgentCursor(x: Double(pt.x), y: Double(pt.y), kind: "type") }
    return ["method": used, "characters": text.count, "delivery": "foreground"]
}

func engKey(combo: String, repeatCount: Int, foreground: Bool = false) throws -> [String: Any] {
    guard let (code, flags) = parseCombo(combo) else { throw EngineError(message: "unknown key combo: \(combo)") }
    let n = max(1, min(100, repeatCount))
    if !foreground {
        let pid = SkyLightBridge.shared.available ? keyTargetPid() : 0
        guard pid > 0 else { throw EngineError(message: "no target app for background key input: click the target app first, or pass foreground:true to send the shortcut to the frontmost app.") }
        for i in 0..<n {
            _ = bgKey(pid: pid, code: code, flags: flags, down: true)
            usleep(12_000)
            _ = bgKey(pid: pid, code: code, flags: flags, down: false)
            if i + 1 < n { usleep(24_000) }
        }
        if let pt = engBgPoint { emitAgentCursor(x: Double(pt.x), y: Double(pt.y), kind: "key", pid: pid) }
        return ["combo": combo, "repeat": n, "delivery": "background", "pid": Int(pid)]
    }
    for i in 0..<n {
        postKeyEvent(code: code, flags: flags, down: true)
        usleep(12_000)
        postKeyEvent(code: code, flags: flags, down: false)
        if i + 1 < n { usleep(24_000) }
    }
    if let pt = engBgPoint { emitAgentCursor(x: Double(pt.x), y: Double(pt.y), kind: "key") }
    return ["combo": combo, "repeat": n, "delivery": "foreground"]
}

func engineSeeAfter(_ cap: EngineCapture, baseline: [UInt8], did: CGDirectDisplayID, args: [String: Any], res: inout [String: Any]) throws {
    let timeout = max(50, min(5000, jInt(args, "see_timeout_ms") ?? 650))
    let quiet = max(60, min(1500, jInt(args, "see_quiet_ms") ?? 220))
    let maxWait = max(100, min(4000, jInt(args, "see_max_wait_ms") ?? 1300))
    let w = cap.waitChangeSig(did: did, baseline: baseline, timeoutMs: timeout)
    if w.changed {
        let st = cap.waitStableSig(did: did, quietMs: quiet, timeoutMs: maxWait)
        var shotArgs: [String: Any] = ["scope": "desktop", "max_side": jInt(args, "see_max_side") ?? 1400, "quality": jDbl(args, "see_quality") ?? 0.78]
        if let out = jStr(args, "see_out") { shotArgs["out"] = out } else { shotArgs["out"] = chatCacheDir() + "/shots/see-\(Int(Date().timeIntervalSince1970 * 1000)).jpg" }
        let meta = try engineShotRequest(cap, args: shotArgs)
        res["changed"] = true
        res["change_ms"] = w.waitMs
        res["change_cells"] = w.cells
        res["settle_ms"] = st.ms
        res["shot"] = meta
    } else {
        res["changed"] = false
        res["waited_ms"] = w.waitMs
        res["max_cells"] = w.maxCells
    }
}

func engineAction(_ cmd: String, _ args: [String: Any], _ cap: EngineCapture) throws -> [String: Any] {
    cap.ensureStarted()
    if let e = cap.startError { throw EngineError(message: "warm capture unavailable: \(e)") }
    try engineRequireUnlocked()
    var watchDid = cap.mainID
    if let x = jDbl(args, "x"), let y = jDbl(args, "y") { watchDid = cap.displayForRect(CGRect(x: x, y: y, width: 1, height: 1)) }
    else if let x = jDbl(args, "x1"), let y = jDbl(args, "y1") { watchDid = cap.displayForRect(CGRect(x: x, y: y, width: 1, height: 1)) }
    _ = cap.waitForFrame(did: watchDid, timeoutMs: 400)
    let baselineSig = cap.currentSignature(watchDid)
    let t0 = Date()
    var res: [String: Any] = [:]
    let fg = jBool(args, "foreground") ?? false
    switch cmd {
    case "click":
        res = engClick(x: jDbl(args, "x") ?? 0, y: jDbl(args, "y") ?? 0, button: jStr(args, "button") ?? "left", count: jInt(args, "count") ?? 1, mods: jStr(args, "mods"), duration: jInt(args, "duration_ms") ?? 25, foreground: fg)
    case "move":
        res = engMove(x: jDbl(args, "x") ?? 0, y: jDbl(args, "y") ?? 0, duration: jInt(args, "duration_ms") ?? 25, foreground: fg)
    case "drag":
        res = engDrag(x1: jDbl(args, "x1") ?? 0, y1: jDbl(args, "y1") ?? 0, x2: jDbl(args, "x2") ?? 0, y2: jDbl(args, "y2") ?? 0, button: jStr(args, "button") ?? "left", duration: jInt(args, "duration_ms") ?? 320, mods: jStr(args, "mods"), foreground: fg)
    case "scroll":
        res = engScroll(amount: jInt(args, "amount") ?? 0, hamount: jInt(args, "hamount") ?? 0, x: jDbl(args, "x"), y: jDbl(args, "y"), foreground: fg)
    case "type":
        res = engType(text: jStr(args, "text") ?? "", method: jStr(args, "method") ?? "auto", delayMs: max(1, jInt(args, "delay_ms") ?? 6), foreground: fg)
    case "key":
        res = try engKey(combo: jStr(args, "combo") ?? "", repeatCount: jInt(args, "repeat") ?? 1, foreground: fg)
    default:
        throw EngineError(message: "unknown action: \(cmd)")
    }
    if (res["delivery"] as? String) == "failed" {
        throw EngineError(message: (res["message"] as? String) ?? "background input failed; retry with foreground:true")
    }
    res["ok"] = true
    res["ms"] = Int(Date().timeIntervalSince(t0) * 1000)
    if jBool(args, "see") ?? false {
        try engineSeeAfter(cap, baseline: baselineSig, did: watchDid, args: args, res: &res)
    }
    return res
}

// MARK: engine OCR

var ocrPrewarmed = false

func engineWarmOCR() {
    if ocrPrewarmed { return }
    ocrPrewarmed = true
    DispatchQueue.global(qos: .utility).async {
        // Force Vision's accurate model (zh-Hans) to load once per engine process (~13 s cold, then ~0.4 s per call).
        let size = 128
        let cs = CGColorSpaceCreateDeviceRGB()
        if let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
            ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
            if let cg = ctx.makeImage() {
                let req = VNRecognizeTextRequest()
                req.recognitionLevel = .accurate
                req.recognitionLanguages = ["zh-Hans", "en-US"]
                req.usesLanguageCorrection = false
                let h = VNImageRequestHandler(cgImage: cg, options: [:])
                try? h.perform([req])
            }
        }
    }
}

var ocrCacheKey = ""
var ocrCacheSig: [UInt8] = []
var ocrCacheLines: [[String: Any]] = []

func engineOCR(_ cap: EngineCapture, scope: String, args: [String: Any]) throws -> (lines: [[String: Any]], shotID: UInt64, ms: Int) {
    cap.ensureStarted()
    if let e = cap.startError { throw EngineError(message: "warm capture unavailable: \(e)") }
    var rectOpt: CGRect? = nil
    var did = cap.mainID
    if scope == "window" {
        let (r, _) = try engineResolveWindowRect(args)
        rectOpt = r
        did = cap.displayForRect(r)
    } else if scope == "region" {
        if let reg = args["region"] as? [String: Any] {
            let rx = jDbl(reg, "x") ?? 0, ry = jDbl(reg, "y") ?? 0, rw = jDbl(reg, "width") ?? 0, rh = jDbl(reg, "height") ?? 0
            if rw < 1 || rh < 1 { throw EngineError(message: "region must be x,y,w,h in screen points") }
            rectOpt = CGRect(x: rx, y: ry, width: rw, height: rh)
            did = cap.displayForRect(rectOpt!)
        }
    }
    guard let snap = cap.waitForFrame(did: did, timeoutMs: 3000), let d = cap.state(did) else { throw EngineError(message: "no frame available") }
    let frameCI = CIImage(cvPixelBuffer: snap.frame)
    let fw = frameCI.extent.width, fh = frameCI.extent.height
    let scaleX = fw / CGFloat(d.ptW), scaleY = fh / CGFloat(d.ptH)
    var pxRect = CGRect(x: 0, y: 0, width: fw, height: fh)
    var originPtX = d.originX, originPtY = d.originY, wPt = d.ptW, hPt = d.ptH
    if let r = rectOpt {
        pxRect = CGRect(x: (CGFloat(r.origin.x - CGFloat(d.originX)) * scaleX).rounded(), y: (CGFloat(r.origin.y - CGFloat(d.originY)) * scaleY).rounded(), width: (CGFloat(r.width) * scaleX).rounded(), height: (CGFloat(r.height) * scaleY).rounded())
        pxRect = pxRect.intersection(CGRect(x: 0, y: 0, width: fw, height: fh))
        if pxRect.isNull || pxRect.width < 1 || pxRect.height < 1 { throw EngineError(message: "ocr region is outside the display") }
        originPtX = Double(d.originX) + Double(pxRect.origin.x) / Double(scaleX)
        originPtY = Double(d.originY) + Double(pxRect.origin.y) / Double(scaleY)
        wPt = Double(pxRect.width) / Double(scaleX)
        hPt = Double(pxRect.height) / Double(scaleY)
    }
    let fast = jBool(args, "fast") ?? false
    let maxOcrSide = max(400, min(3000, jInt(args, "ocr_max_side") ?? 1600))
    let sigNow = cap.signature(snap.frame)
    let cacheKey = "\(d.id)|\(Int(pxRect.origin.x)),\(Int(pxRect.origin.y)),\(Int(pxRect.width)),\(Int(pxRect.height))|\(fast)|\(maxOcrSide)"
    let t0 = Date()
    if cacheKey == ocrCacheKey, !ocrCacheSig.isEmpty, !EngineCapture.sigChanged(ocrCacheSig, sigNow).0 {
        ocrCacheSig = sigNow
        return (ocrCacheLines, snap.seq, 0)
    }
    var ci = frameCI.cropped(to: pxRect)
    let ocrScale = min(1.0, Double(maxOcrSide) / Double(max(pxRect.width, pxRect.height)))
    if ocrScale < 1.0 {
        ci = ci.transformed(by: CGAffineTransform(scaleX: CGFloat(ocrScale), y: CGFloat(ocrScale)))
    }
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = fast ? .fast : .accurate
    req.recognitionLanguages = ["zh-Hans", "en-US"]
    req.usesLanguageCorrection = false
    req.minimumTextHeight = 0.004
    let handler = VNImageRequestHandler(ciImage: ci, options: [:])
    try handler.perform([req])
    var lines: [[String: Any]] = []
    for obs in (req.results ?? []) {
        guard let cand = obs.topCandidates(1).first else { continue }
        let s = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { continue }
        let bb = obs.boundingBox
        let x = originPtX + Double(bb.minX) * wPt
        let y = originPtY + (1.0 - Double(bb.maxY)) * hPt
        let w = Double(bb.width) * wPt
        let h = Double(bb.height) * hPt
        lines.append(["t": s, "c": Double(cand.confidence), "x": x, "y": y, "w": w, "h": h, "cx": x + w / 2.0, "cy": y + h / 2.0])
    }
    lines.sort { a, b in
        let ay = (a["y"] as? Double) ?? 0, by = (b["y"] as? Double) ?? 0
        if abs(ay - by) > 8 { return ay < by }
        let ax = (a["x"] as? Double) ?? 0, bx = (b["x"] as? Double) ?? 0
        return ax < bx
    }
    ocrCacheKey = cacheKey
    ocrCacheSig = sigNow
    ocrCacheLines = lines
    return (lines, snap.seq, Int(Date().timeIntervalSince(t0) * 1000))
}

func normalizeOcrText(_ s: String) -> String {
    let drop = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{00B7}.,\u{FF0C}\u{3002}:\u{FF1A};\u{FF1B}!\u{FF01}?\u{FF1F}()\u{FF08}\u{FF09}[]\u{3010}\u{3011}<>\u{300A}\u{300B}\"'\u{201C}\u{201D}\u{2018}\u{2019}|-\u{2014}\u{2013}_/\\"))
    return s.lowercased().components(separatedBy: drop).joined()
}

func engineClickTextCore(_ cap: EngineCapture, query: String, nth: Int, exact: Bool, fast: Bool, region: CGRect?, foreground: Bool = false) throws -> ([String: Any], CGDirectDisplayID, [UInt8], [String: Any]) {
    if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw EngineError(message: "click_text requires text") }
    var ocrArgs: [String: Any] = ["max_lines": 250, "fast": fast]
    if let r = region { ocrArgs["region"] = ["x": Double(r.origin.x), "y": Double(r.origin.y), "width": Double(r.width), "height": Double(r.height)] }
    let scope: String = region == nil ? "desktop" : "region"
    let ocr = try engineOCR(cap, scope: scope, args: ocrArgs)
    let lines = ocr.lines
    let nq = normalizeOcrText(query)
    var matches: [(Int, [String: Any])] = []
    for l in lines {
        guard let t = l["t"] as? String else { continue }
        let nt = normalizeOcrText(t)
        if nt.isEmpty { continue }
        var score = 0
        if nt == nq { score = 100 }
        else if !exact && nt.hasPrefix(nq) { score = 86 }
        else if !exact && nt.contains(nq) { score = 72 }
        if score > 0 {
            let penalty = min(24, max(0, nt.count - nq.count))
            matches.append((score - penalty, l))
        }
    }
    if matches.isEmpty {
        let sample = lines.compactMap { $0["t"] as? String }.prefix(8).joined(separator: " | ")
        throw EngineError(message: "text not found: \"\(query)\". Visible: \(sample)")
    }
    matches.sort { a, b in
        if a.0 != b.0 { return a.0 > b.0 }
        let ay = (a.1["y"] as? Double) ?? 0, by = (b.1["y"] as? Double) ?? 0
        if abs(ay - by) > 6 { return ay < by }
        let ax = (a.1["x"] as? Double) ?? 0, bx = (b.1["x"] as? Double) ?? 0
        return ax < bx
    }
    if nth < 0 || nth >= matches.count { throw EngineError(message: "only \(matches.count) match(es) for \"\(query)\"") }
    let pick = matches[nth].1
    let cx = pick["cx"] as? Double ?? 0, cy = pick["cy"] as? Double ?? 0
    let did = cap.displayForRect(CGRect(x: cx, y: cy, width: 1, height: 1))
    _ = cap.waitForFrame(did: did, timeoutMs: 300)
    let baseSig = cap.currentSignature(did)
    var res = engClick(x: cx, y: cy, button: "left", count: 1, mods: nil, duration: 25, foreground: foreground)
    if (res["delivery"] as? String) == "failed" { throw EngineError(message: (res["message"] as? String) ?? "background click failed; retry with foreground:true") }
    res["matched"] = pick["t"] ?? ""
    res["conf"] = pick["c"] ?? 0
    res["cx"] = cx
    res["cy"] = cy
    res["ocr_ms"] = ocr.ms
    return (res, did, baseSig, ocrArgs)
}

func engineClickText(_ args: [String: Any], _ cap: EngineCapture) throws -> [String: Any] {
    try engineRequireUnlocked()
    let query = jStr(args, "text") ?? ""
    let nth = max(0, jInt(args, "nth") ?? 0)
    let exact = jBool(args, "exact") ?? false
    let fast = jBool(args, "fast") ?? false
    var region: CGRect? = nil
    if let reg = args["region"] as? [String: Any] {
        let rx = jDbl(reg, "x") ?? 0, ry = jDbl(reg, "y") ?? 0, rw = jDbl(reg, "width") ?? 0, rh = jDbl(reg, "height") ?? 0
        if rw >= 1 && rh >= 1 { region = CGRect(x: rx, y: ry, width: rw, height: rh) }
    }
    let t0 = Date()
    var (res, did, baseSig, _) = try engineClickTextCore(cap, query: query, nth: nth, exact: exact, fast: fast, region: region, foreground: jBool(args, "foreground") ?? false)
    res["ms"] = Int(Date().timeIntervalSince(t0) * 1000)
    if jBool(args, "see") ?? true {
        try engineSeeAfter(cap, baseline: baseSig, did: did, args: args, res: &res)
    }
    return res
}

// MARK: engine batch DSL

func engTokens(_ rest: String) -> [String] {
    return rest.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
}

func engLastFrameMap() -> (ox: Double, oy: Double, sx: Double, sy: Double)? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: chatCacheDir() + "/last-frame.json")),
          let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let ox = j["origin_x"] as? Double, let oy = j["origin_y"] as? Double,
          let wp = j["width_pt"] as? Double, let hp = j["height_pt"] as? Double,
          let iw = j["image_width"] as? Double, let ih = j["image_height"] as? Double, iw > 0, ih > 0 else { return nil }
    return (ox, oy, wp / iw, hp / ih)
}

func engResolvePoint(_ raw: String, px: Bool) throws -> (Double, Double) {
    let parts = raw.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
    guard parts.count == 2, let x = parts[0], let y = parts[1] else { throw EngineError(message: "bad coordinate: \(raw) (expected X,Y)") }
    if !px { return (x, y) }
    guard let m = engLastFrameMap() else { throw EngineError(message: "px coordinates need a recent cu_screenshot first") }
    return (m.ox + x * m.sx, m.oy + y * m.sy)
}

func engineOCRTextLines(_ lines: [[String: Any]], maxLines: Int, startIndex: Int = 0) -> [String] {
    var out: [String] = []
    for l in lines.dropFirst(startIndex).prefix(maxLines) {
        guard let t = l["t"] as? String else { continue }
        let cx = Int(((l["cx"] as? Double) ?? 0).rounded()), cy = Int(((l["cy"] as? Double) ?? 0).rounded())
        out.append("(\(cx),\(cy)) \(t)")
    }
    return out
}

func doCheckDelivery(_ r: [String: Any]) throws {
    if (r["delivery"] as? String) == "failed" {
        throw EngineError(message: (r["message"] as? String) ?? "background input failed; retry with the fg token on that line.")
    }
}

func engineDo(_ args: [String: Any], _ cap: EngineCapture) throws -> [String: Any] {
    cap.ensureStarted()
    if let e = cap.startError { throw EngineError(message: "warm capture unavailable: \(e)") }
    try engineRequireUnlocked()
    let script = jStr(args, "script") ?? jStr(args, "steps") ?? ""
    let rawLines = script.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && !$0.hasPrefix("#") }
    let t0 = Date()
    var results: [[String: Any]] = []
    var finalShot: [String: Any]? = nil
    var autoShot = jBool(args, "auto_shot") ?? true
    let doFgDefault = jBool(args, "foreground") ?? false
    let outerMaxSide = Int(jDbl(args, "max_side") ?? 1400)
    let outerQuality = jDbl(args, "quality") ?? 0.78
    var failed = false

    func takeShot(grid: Bool, maxSide: Int) throws -> [String: Any] {
        let out = chatCacheDir() + "/shots/do-\(Int(Date().timeIntervalSince1970 * 1000))-\(Int.random(in: 100...999)).jpg"
        return try engineShotRequest(cap, args: ["scope": "desktop", "out": out, "max_side": maxSide, "quality": outerQuality, "grid": grid])
    }

    for line in rawLines {
        let split = line.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
        let cmd = String(split[0]).lowercased()
        let rest = split.count > 1 ? String(split[1]).trimmingCharacters(in: .whitespaces) : ""
        let lt0 = Date()
        do {
            var info: [String: Any] = ["cmd": cmd, "ok": true]
            switch cmd {
            case "click":
                let toks = engTokens(rest)
                guard let first = toks.first else { throw EngineError(message: "click needs X,Y") }
                var button = "left", count = 1, ms = 25
                var mods: String? = nil
                var px = false
                var useFg = doFgDefault
                for t in toks.dropFirst() {
                    switch t {
                    case "left": button = "left"
                    case "right": button = "right"
                    case "middle": button = "middle"
                    case "x2": count = 2
                    case "x3": count = 3
                    case "px": px = true
                    case "fg", "foreground": useFg = true
                    default:
                        if t.hasPrefix("mods=") { mods = String(t.dropFirst(5)) }
                        else if t.hasPrefix("ms="), let v = Int(t.dropFirst(3)) { ms = v }
                    }
                }
                let (x, y) = try engResolvePoint(first, px: px)
                let r = engClick(x: x, y: y, button: button, count: count, mods: mods, duration: ms, foreground: useFg)
                try doCheckDelivery(r)
                info["x"] = x; info["y"] = y; info["button"] = button; info["delivery"] = r["delivery"] ?? ""
            case "click_text":
                var toks = engTokens(rest)
                var nth = 0, exact = false, fast = false
                var textToks: [String] = []
                for t in toks {
                    if t.hasPrefix("nth="), let v = Int(t.dropFirst(4)) { nth = v }
                    else if t == "exact" { exact = true }
                    else if t == "fast" { fast = true }
                    else { textToks.append(t) }
                }
                var query = textToks.joined(separator: " ")
                if query.hasPrefix("\"") && query.hasSuffix("\"") && query.count >= 2 { query = String(query.dropFirst().dropLast()) }
                var region: CGRect? = nil
                if let rx = jDbl(args, "region_x"), let ry = jDbl(args, "region_y"), let rw = jDbl(args, "region_w"), let rh = jDbl(args, "region_h"), rw > 0, rh > 0 { region = CGRect(x: rx, y: ry, width: rw, height: rh) }
                let (r, _, _, _) = try engineClickTextCore(cap, query: query, nth: nth, exact: exact, fast: fast, region: region, foreground: doFgDefault || toks.contains("fg") || toks.contains("foreground"))
                info["delivery"] = r["delivery"] ?? ""
                info["matched"] = r["matched"] ?? ""
                info["cx"] = r["cx"] ?? 0; info["cy"] = r["cy"] ?? 0
                info["ocr_ms"] = r["ocr_ms"] ?? 0
                toks.removeAll()
            case "move":
                let toks = engTokens(rest)
                guard let first = toks.first else { throw EngineError(message: "move needs X,Y") }
                var ms = 25; var px = false; var useFg = doFgDefault
                for t in toks.dropFirst() { if t == "px" { px = true } else if t == "fg" || t == "foreground" { useFg = true } else if t.hasPrefix("ms="), let v = Int(t.dropFirst(3)) { ms = v } }
                let (x, y) = try engResolvePoint(first, px: px)
                let r = engMove(x: x, y: y, duration: ms, foreground: useFg)
                try doCheckDelivery(r)
                info["x"] = x; info["y"] = y; info["delivery"] = r["delivery"] ?? ""
            case "drag":
                let toks = engTokens(rest)
                guard toks.count >= 2 else { throw EngineError(message: "drag needs X1,Y1 X2,Y2") }
                var button = "left", ms = 320; var mods: String? = nil; var px = false; var useFg = doFgDefault
                for t in toks.dropFirst(2) {
                    switch t { case "left", "right", "middle": button = t; case "px": px = true; case "fg", "foreground": useFg = true; default: if t.hasPrefix("ms="), let v = Int(t.dropFirst(3)) { ms = v } else if t.hasPrefix("mods=") { mods = String(t.dropFirst(5)) } }
                }
                let (x1, y1) = try engResolvePoint(toks[0], px: px)
                let (x2, y2) = try engResolvePoint(toks[1], px: px)
                let r = engDrag(x1: x1, y1: y1, x2: x2, y2: y2, button: button, duration: ms, mods: mods, foreground: useFg)
                try doCheckDelivery(r)
                info["from"] = [x1, y1]; info["to"] = [x2, y2]; info["delivery"] = r["delivery"] ?? ""
            case "scroll":
                let toks = engTokens(rest)
                guard let first = toks.first, let dy = Int(first.replacingOccurrences(of: "dy=", with: "")) else { throw EngineError(message: "scroll needs DY [DX] [at=X,Y]") }
                var dx = 0; var atX: Double? = nil; var atY: Double? = nil; var px = false; var useFg = doFgDefault
                for t in toks.dropFirst() {
                    if t == "px" { px = true }
                    else if t == "fg" || t == "foreground" { useFg = true }
                    else if t.hasPrefix("at=") {
                        let parts = t.dropFirst(3).split(separator: ",").compactMap { Double($0) }
                        if parts.count == 2 { atX = parts[0]; atY = parts[1] }
                    } else if let v = Int(t) { dx = v }
                }
                if px, let ax = atX, let ay = atY, let m = engLastFrameMap() { atX = m.ox + ax * m.sx; atY = m.oy + ay * m.sy }
                let r = engScroll(amount: dy, hamount: dx, x: atX, y: atY, foreground: useFg)
                try doCheckDelivery(r)
                info["dy"] = dy; info["dx"] = dx; info["delivery"] = r["delivery"] ?? ""
            case "type":
                let text = rest.replacingOccurrences(of: "\\n", with: "\n")
                if text.isEmpty { throw EngineError(message: "type needs text") }
                let r = engType(text: text, method: jStr(args, "type_method") ?? "auto", delayMs: 6, foreground: doFgDefault)
                try doCheckDelivery(r)
                info["chars"] = r["characters"] ?? 0; info["method"] = r["method"] ?? ""; info["delivery"] = r["delivery"] ?? ""
            case "key":
                if rest.isEmpty { throw EngineError(message: "key needs a combo") }
                let r = try engKey(combo: rest, repeatCount: 1, foreground: doFgDefault)
                info["combo"] = rest; info["delivery"] = r["delivery"] ?? ""
            case "wait", "sleep":
                let ms = max(0, min(10000, Int(rest) ?? jInt(args, "wait_ms") ?? 0))
                usleep(useconds_t(ms * 1000))
                info["waited_ms"] = ms
            case "wait_change":
                let ms = max(50, min(8000, Int(rest) ?? 800))
                let did = cap.mainID
                let base = cap.currentSignature(did)
                let w = cap.waitChangeSig(did: did, baseline: base, timeoutMs: ms)
                info["changed"] = w.changed; info["waited_ms"] = w.waitMs
            case "wait_stable":
                let toks = engTokens(rest)
                let quiet = toks.count > 0 ? (Int(toks[0]) ?? 250) : 250
                let maxW = toks.count > 1 ? (Int(toks[1]) ?? 1500) : 1500
                let st = cap.waitStableSig(did: cap.mainID, quietMs: max(60, min(1500, quiet)), timeoutMs: max(100, min(5000, maxW)))
                info["stable_ms"] = st.ms; info["frames"] = st.frames
            case "wait_text":
                var toks = engTokens(rest)
                var ms = 2500; var fast = false; var textToks: [String] = []
                for t in toks {
                    if t.hasPrefix("ms="), let v = Int(t.dropFirst(3)) { ms = v }
                    else if t == "fast" { fast = true }
                    else { textToks.append(t) }
                }
                var query = textToks.joined(separator: " ")
                if query.hasPrefix("\"") && query.hasSuffix("\"") && query.count >= 2 { query = String(query.dropFirst().dropLast()) }
                if query.isEmpty { throw EngineError(message: "wait_text needs text") }
                let nq = normalizeOcrText(query)
                let deadline = Date().addingTimeInterval(Double(max(100, min(15000, ms))) / 1000.0)
                var found = false
                var ocrMs = 0
                while Date() < deadline {
                    let ocr = try engineOCR(cap, scope: "desktop", args: ["fast": fast, "max_lines": 250])
                    ocrMs = ocr.ms
                    if ocr.lines.contains(where: { l in normalizeOcrText((l["t"] as? String) ?? "").contains(nq) }) { found = true; break }
                    usleep(70_000)
                }
                if !found { throw EngineError(message: "wait_text timeout (\(ms)ms): \"\(query)\" did not appear") }
                info["found"] = query; info["ocr_ms"] = ocrMs
                toks.removeAll()
            case "ocr":
                let toks = engTokens(rest)
                var maxL = 40; var fast = false
                for t in toks { if t.hasPrefix("max="), let v = Int(t.dropFirst(4)) { maxL = max(1, min(250, v)) } else if t == "fast" { fast = true } }
                let ocr = try engineOCR(cap, scope: "desktop", args: ["fast": fast, "max_lines": 250])
                info["ocr"] = engineOCRTextLines(ocr.lines, maxLines: maxL)
                info["ocr_ms"] = ocr.ms
            case "shot":
                let toks = engTokens(rest)
                if toks.contains("off") { autoShot = false; info["shot"] = "off" }
                else {
                    var g = false; var m = outerMaxSide
                    for t in toks { if t == "grid" { g = true } else if t.hasPrefix("max="), let v = Int(t.dropFirst(4)) { m = max(200, min(2800, v)) } }
                    let meta = try takeShot(grid: g, maxSide: m)
                    finalShot = meta
                    info["captured"] = true
                }
            default:
                throw EngineError(message: "unknown command: \(cmd)")
            }
            info["ms"] = Int(Date().timeIntervalSince(lt0) * 1000)
            results.append(info)
        } catch {
            let msg = (error as? EngineError)?.message ?? error.localizedDescription
            results.append(["cmd": cmd, "ok": false, "error": msg, "ms": Int(Date().timeIntervalSince(lt0) * 1000)])
            failed = true
            break
        }
    }
    if autoShot && finalShot == nil {
        let g = jBool(args, "grid") ?? false
        if let meta = try? takeShot(grid: g, maxSide: outerMaxSide) { finalShot = meta }
    }
    var out: [String: Any] = ["ok": true, "results": results, "total_ms": Int(Date().timeIntervalSince(t0) * 1000), "failed": failed]
    if let s = finalShot { out["shot"] = s }
    return out
}

// MARK: engine stdio loop

func engineHandle(_ cmd: String, _ args: [String: Any], _ cap: EngineCapture) throws -> [String: Any] {
    switch cmd {
    case "ping": return ["ok": true, "version": CU_VERSION, "pid": Int(getpid())]
    case "warm":
        cap.ensureStarted()
        engineWarmOCR()
        if let e = cap.startError { throw EngineError(message: e) }
        return ["ok": true, "displays": cap.order.count]
    case "shot": return try engineShotRequest(cap, args: args)
    case "windows":
        var out: [String: Any] = ["ok": true, "frontmost": frontmostDict(), "windows": windowInfos(all: jBool(args, "all") ?? false, appFilter: jStr(args, "app"), pidFilter: jInt(args, "pid"))]
        return out
    case "frontmost":
        let fm = frontmostDict()
        var wins: [[String: Any]] = []
        if let pid = fm["pid"] as? Int, pid != 0 { wins = windowInfos(all: false, pidFilter: pid) }
        return ["ok": true, "frontmost": fm, "windows": wins]
    case "click", "move", "drag", "scroll", "type", "key":
        return try engineAction(cmd, args, cap)
    case "ocr":
        let scope = jStr(args, "scope") ?? "desktop"
        let ocr = try engineOCR(cap, scope: scope, args: args)
        let maxLines = max(1, min(300, jInt(args, "max_lines") ?? 120))
        return ["ok": true, "lines": Array(ocr.lines.prefix(maxLines)), "count": ocr.lines.count, "ocr_ms": ocr.ms, "shot_id": ocr.shotID]
    case "click_text":
        return try engineClickText(args, cap)
    case "do":
        return try engineDo(args, cap)
    case "wait":
        let ms = max(0, min(10000, jInt(args, "ms") ?? 500))
        usleep(useconds_t(ms * 1000))
        return ["ok": true, "waited_ms": ms]
    default:
        throw EngineError(message: "unknown engine command: \(cmd)")
    }
}

func engineProcessLine(_ t: String, _ cap: EngineCapture) {
    let id: Any
    let cmd: String
    var args: [String: Any] = [:]
    if let data = t.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        id = obj["id"] ?? 0
        cmd = obj["cmd"] as? String ?? ""
        args = obj["args"] as? [String: Any] ?? [:]
    } else {
        engineWrite(["id": 0, "ok": false, "error": "bad request json"])
        return
    }
    do {
        let res = try engineHandle(cmd, args, cap)
        engineWrite(["id": id, "ok": true, "result": res])
    } catch {
        let msg = (error as? EngineError)?.message ?? error.localizedDescription
        engineWrite(["id": id, "ok": false, "error": msg])
    }
}

func cmdEngine(_ a: Args) {
    let cap = EngineCapture()
    // warm up the capture stream and (in the background) the Vision OCR model so the first calls are instant
    cap.ensureStarted()
    engineWarmOCR()
    // IMPORTANT: ScreenCaptureKit only keeps delivering frames while the main run loop is running,
    // so stdin is read on a background thread and every request is processed on the main thread.
    // Requests run on their own serial queue so the main run loop stays free for ScreenCaptureKit frame delivery.
    let engineQueue = DispatchQueue(label: "skydivecu.engine.serial", qos: .userInteractive)
    let reader = Thread {
        while let line = readLine(strippingNewline: true) {
            let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { continue }
            engineQueue.async { engineProcessLine(t, cap) }
        }
        DispatchQueue.main.async { exit(0) }
    }
    reader.start()
    while true { RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.25)) }
}

// MARK: - Main

let argv = Array(CommandLine.arguments.dropFirst())
guard let cmd = argv.first else { fail("usage: cu <doctor|screens|frontmost|apps|launch|activate|windows|shot|click|move|drag|scroll|type|key|clipboard-get|clipboard-set|ax>") }
let a = Args(Array(argv.dropFirst()))

switch cmd {
case "doctor":
    var out: [String: Any] = [
        "ok": true,
        "version": CU_VERSION,
        "macos": ProcessInfo.processInfo.operatingSystemVersionString,
        "accessibility": AXIsProcessTrusted(),
        "screens": screenInfos(),
        "frontmost": frontmostDict(),
        "locked": isScreenLocked(),
    ]
    out["screen_recording"] = CGPreflightScreenCaptureAccess()
    emit(out)
case "screens":
    emit(["ok": true, "screens": screenInfos()])
case "frontmost":
    let fm = frontmostDict()
    var wins: [[String: Any]] = []
    if let pid = fm["pid"] as? Int, pid != 0 {
        wins = windowInfos(all: false, pidFilter: pid)
    }
    emit(["ok": true, "frontmost": fm, "windows": wins])
case "apps":
    var out: [String: Any] = [
        "ok": true,
        "frontmost": frontmostDict(),
        "running": runningApps().map { appDict($0) },
    ]
    if a.bool("installed") { out["installed"] = installedApps() }
    emit(out)
case "launch":
    var openArgs: [String] = []
    if let p = a.str("path") { openArgs = [p] }
    else if let b = a.str("bundle") { openArgs = ["-b", b] }
    else if let app = a.str("app") { openArgs = ["-a", app] }
    else { fail("launch requires --app NAME, --bundle ID or --path PATH") }
    func runOpen(_ args: [String]) -> (Int32, String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = args
        let pipe = Pipe()
        p.standardError = pipe
        p.standardOutput = pipe
        do { try p.run() } catch { return (1, "failed to run open: \(error)") }
        p.waitUntilExit()
        let e = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        return (p.terminationStatus, e.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    var (rc, err) = runOpen(openArgs)
    var launched = openArgs
    if rc != 0, let name = a.str("app") {
        if let path = findInstalledAppPath(name) ?? spotlightAppPath(name) {
            launched = [path]
            (rc, err) = runOpen(launched)
        }
    }
    if rc != 0 { fail("open failed: \(err)") }
    emit(["ok": true, "launched": launched])
case "activate":
    guard let app = findRunningApp(a) else {
        fail("app not running. Use launch first, or pass --app NAME / --pid N")
    }
    let ok = app.activate(options: [.activateAllWindows])
    usleep(280_000)
    writeAgentTarget(pid: app.processIdentifier)
    engBgTarget = nil
    emit(["ok": true, "activated": ok, "app": appDict(app)])
case "windows":
    emit([
        "ok": true,
        "frontmost": frontmostDict(),
        "windows": windowInfos(all: a.bool("all"), appFilter: a.str("app"), pidFilter: a.int("pid")),
    ])
case "shot":
    cmdShot(a)
case "click":
    cmdClick(a)
case "move":
    cmdMove(a)
case "drag":
    cmdDrag(a)
case "scroll":
    cmdScroll(a)
case "type":
    cmdType(a)
case "key":
    cmdKey(a)
case "clipboard-get":
    cmdClipboardGet()
case "clipboard-set":
    cmdClipboardSet(a)
case "ax":
    cmdAX(a)
case "chat":
    cmdChat(a)
case "voice":
    cmdVoice(a)
case "halo":
    cmdHalo(a)
case "engine":
    cmdEngine(a)
default:
    fail("unknown command: \(cmd)")
}
