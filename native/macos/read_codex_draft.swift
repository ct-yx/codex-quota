import ApplicationServices
import AppKit
import Foundation

struct TextArea: Codable {
    let text: String
    let focused: Bool
}

struct Attachment: Codable {
    let name: String
}

struct Result: Codable {
    let ok: Bool
    let title: String?
    let text: String?
    let focused: Bool
    let attachments: [Attachment]
    let attachmentsKnown: Bool
    let axTrusted: Bool
    let axError: String?
    let error: String?
}

var lastAXError: AXError = .success

func attribute(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    guard status == .success else { lastAXError = status; return nil }
    return value
}

func axErrorName(_ error: AXError) -> String {
    switch error {
    case .success: return "success"
    case .failure: return "failure"
    case .illegalArgument: return "illegalArgument"
    case .invalidUIElement: return "invalidUIElement"
    case .invalidUIElementObserver: return "invalidUIElementObserver"
    case .cannotComplete: return "cannotComplete"
    case .attributeUnsupported: return "attributeUnsupported"
    case .actionUnsupported: return "actionUnsupported"
    case .notificationUnsupported: return "notificationUnsupported"
    case .notImplemented: return "notImplemented"
    case .notificationAlreadyRegistered: return "notificationAlreadyRegistered"
    case .notificationNotRegistered: return "notificationNotRegistered"
    case .apiDisabled: return "apiDisabled"
    case .noValue: return "noValue"
    case .parameterizedAttributeUnsupported: return "parameterizedAttributeUnsupported"
    case .notEnoughPrecision: return "notEnoughPrecision"
    @unknown default: return "unknown(\(error.rawValue))"
    }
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

func elementAttribute(_ element: AXUIElement, _ key: String) -> AXUIElement? {
    guard let value = attribute(element, key) else { return nil }
    let result: AXUIElement = value as! AXUIElement
    return result
}

func runningCodex() -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications
    return apps.first { app in
        app.bundleIdentifier == "com.openai.codex" || app.bundleURL?.path == "/Applications/ChatGPT.app"
    }
}

let axTrusted = AXIsProcessTrusted()

guard let application = runningCodex() else {
    let data = try! JSONEncoder().encode(Result(ok: false, title: nil, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: nil, error: "找不到正在运行的 ChatGPT/Codex 桌面端"))
    FileHandle.standardOutput.write(data)
    exit(0)
}

let appElement = AXUIElementCreateApplication(application.processIdentifier)
let windows = children(appElement)
var conversationTitle: String?
var textAreas: [TextArea] = []
var attachments: [Attachment] = []

func combinedLabel(_ element: AXUIElement) -> String {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXValueAttribute]
        .compactMap { stringAttribute(element, $0) }
        .joined(separator: " ")
        .lowercased()
}

func isRemovalControl(_ element: AXUIElement) -> Bool {
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    guard role == "AXButton" else { return false }
    let label = combinedLabel(element)
    return ["移除", "删除", "remove", "delete", "attachment"].contains(where: { label.contains($0) })
}

func containsRemovalControl(_ element: AXUIElement, depth: Int = 0) -> Bool {
    if depth > 10 { return false }
    if isRemovalControl(element) { return true }
    return children(element).contains { containsRemovalControl($0, depth: depth + 1) }
}

func looksLikeAttachmentName(_ value: String) -> Bool {
    let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { return false }
    let extensionName = (name as NSString).pathExtension.lowercased()
    return ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "pdf", "txt", "csv", "doc", "docx", "xls", "xlsx", "zip"].contains(extensionName)
}

func collectAttachmentLabels(_ element: AXUIElement, depth: Int = 0) {
    if depth > 8 { return }
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute]
        .compactMap { stringAttribute(element, $0)?.trimmingCharacters(in: .whitespacesAndNewlines) }
    if !isRemovalControl(element) {
        for label in labels where role == "AXPopUpButton" || ((role == "AXButton" || role == "AXStaticText") && looksLikeAttachmentName(label)) {
            attachments.append(Attachment(name: label))
        }
    }
    for child in children(element) { collectAttachmentLabels(child, depth: depth + 1) }
}

func collectAttachments(_ element: AXUIElement) {
    guard containsRemovalControl(element) else { return }
    collectAttachmentLabels(element)
}

func visit(_ element: AXUIElement, depth: Int) {
    if depth > 48 { return }
    let role = stringAttribute(element, kAXRoleAttribute) ?? ""
    if role == "AXGroup" { collectAttachments(element) }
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

guard let focusedWindow = elementAttribute(appElement, kAXFocusedWindowAttribute) else {
    let detail = axTrusted
        ? "找不到当前焦点的 Codex 窗口（AX 错误 \(axErrorName(lastAXError))）"
        : "无法读取 Codex 窗口（AX 错误 \(axErrorName(lastAXError))）。请在系统设置 → 系统与 App 保护覆盖中添加 Read Codex Draft.app，并允许它控制 ChatGPT。"
    let data = try! JSONEncoder().encode(Result(ok: false, title: nil, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: axErrorName(lastAXError), error: detail))
    FileHandle.standardOutput.write(data)
    exit(0)
}
visit(focusedWindow, depth: 0)

var seenAttachmentNames = Set<String>()
let uniqueAttachments = attachments.filter { seenAttachmentNames.insert($0.name).inserted }

let nonEmpty = textAreas.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
let selected = nonEmpty.first(where: { $0.focused }) ?? nonEmpty.max(by: { $0.text.count < $1.text.count })
let result = Result(
    ok: true,
    title: conversationTitle,
    text: selected?.text,
    focused: selected?.focused ?? false,
    attachments: uniqueAttachments,
    attachmentsKnown: !textAreas.isEmpty,
    axTrusted: axTrusted,
    axError: nil,
    error: nil
)
let data = try! JSONEncoder().encode(result)
FileHandle.standardOutput.write(data)
