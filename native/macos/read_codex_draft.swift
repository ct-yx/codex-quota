import ApplicationServices
import AppKit
import Foundation

struct TextArea: Codable {
    let text: String
    let focused: Bool
}

struct Result: Codable {
    let ok: Bool
    let title: String?
    let text: String?
    let focused: Bool
    let error: String?
}

func attribute(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    guard status == .success else { return nil }
    return value
}

func stringAttribute(_ element: AXUIElement, _ key: String) -> String? {
    if let value = attribute(element, key) as? String { return value }
    if let value = attribute(element, key) as? NSAttributedString { return value.string }
    return nil
}

func boolAttribute(_ element: AXUIElement, _ key: String) -> Bool {
    if let value = attribute(element, key) as? Bool { return value }
    if let value = attribute(element, key) as? NSNumber { return value.boolValue }
    return false
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    return (attribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func runningCodex() -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications
    return apps.first { app in
        app.bundleIdentifier == "com.openai.codex" || app.bundleURL?.path == "/Applications/ChatGPT.app"
    }
}

let requestAccess = CommandLine.arguments.contains("--request-access")
if !AXIsProcessTrusted() {
    if requestAccess {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }
    let data = try! JSONEncoder().encode(Result(ok: false, title: nil, text: nil, focused: false, error: "macOS Accessibility 权限未开启"))
    FileHandle.standardOutput.write(data)
    exit(0)
}

guard let application = runningCodex() else {
    let data = try! JSONEncoder().encode(Result(ok: false, title: nil, text: nil, focused: false, error: "找不到正在运行的 ChatGPT/Codex 桌面端"))
    FileHandle.standardOutput.write(data)
    exit(0)
}

let appElement = AXUIElementCreateApplication(application.processIdentifier)
let windows = children(appElement)
var conversationTitle: String?
var textAreas: [TextArea] = []

func visit(_ element: AXUIElement, depth: Int) {
    if depth > 48 { return }
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    if role == "AXWebArea" {
        if let title = stringAttribute(element, kAXTitleAttribute), !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            conversationTitle = title
        }
    }
    if role == "AXTextArea" {
        let value = stringAttribute(element, kAXValueAttribute) ?? ""
        textAreas.append(TextArea(text: value, focused: boolAttribute(element, kAXFocusedAttribute)))
    }
    for child in children(element) { visit(child, depth: depth + 1) }
}

for window in windows { visit(window, depth: 0) }

let nonEmpty = textAreas.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
let selected = nonEmpty.first(where: { $0.focused }) ?? nonEmpty.max(by: { $0.text.count < $1.text.count })
let result = Result(
    ok: true,
    title: conversationTitle,
    text: selected?.text,
    focused: selected?.focused ?? false,
    error: nil
)
let data = try! JSONEncoder().encode(result)
FileHandle.standardOutput.write(data)
