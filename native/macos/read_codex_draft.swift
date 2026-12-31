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
var textAreaElements: [AXUIElement] = []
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
    return ["移除", "remove"].contains(where: { label.contains($0) })
}

func quotedName(_ label: String) -> String? {
    for pair in [("“", "”"), ("\"", "\""), ("‘", "’")] {
        if let start = label.range(of: pair.0)?.upperBound,
           let end = label.range(of: pair.1, range: start..<label.endIndex)?.lowerBound {
            let name = String(label[start..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty { return name }
        }
    }
    return nil
}

var unresolvedRemovalControls = 0

func collectAttachments(_ element: AXUIElement) {
    let kids = children(element)
    let removals = kids.filter { isRemovalControl($0) }
    guard !removals.isEmpty else { return }
    for removal in removals {
        let removalLabel = [kAXTitleAttribute, kAXDescriptionAttribute]
            .compactMap { stringAttribute(removal, $0)?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first ?? ""
        var matched: String?
        for child in kids where !isRemovalControl(child) {
            let role = stringAttribute(child, kAXRoleAttribute) ?? ""
            guard role == "AXPopUpButton" else { continue }
            let title = stringAttribute(child, kAXTitleAttribute)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !title.isEmpty, removalLabel.contains(title) else { continue }
            matched = title
            break
        }
        if matched == nil { matched = quotedName(removalLabel) }
        if let name = matched, !name.isEmpty { attachments.append(Attachment(name: name)) }
        else { unresolvedRemovalControls += 1 }
    }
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
        textAreaElements.append(element)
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

func argumentValue(_ name: String) -> String? {
    let args = CommandLine.arguments
    guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
    return args[index + 1]
}

func emit(_ result: Result) {
    let data = try! JSONEncoder().encode(result)
    FileHandle.standardOutput.write(data)
}

func findSendButton(_ element: AXUIElement, depth: Int = 0) -> AXUIElement? {
    if depth > 10 { return nil }
    for child in children(element) {
        let role = stringAttribute(child, kAXRoleAttribute) ?? ""
        let title = stringAttribute(child, kAXTitleAttribute) ?? ""
        if role == "AXButton" && (title == "发送" || title == "Send") { return child }
        if let found = findSendButton(child, depth: depth + 1) { return found }
    }
    return nil
}

func sendButtonFor(_ textArea: AXUIElement) -> AXUIElement? {
    var current: AXUIElement? = textArea
    for _ in 0..<10 {
        guard let element = current else { return nil }
        if let button = findSendButton(element) { return button }
        current = elementAttribute(element, kAXParentAttribute)
    }
    return nil
}

let sendRequested = CommandLine.arguments.contains("--send")
if sendRequested {
    let expected = (argumentValue("--expect-title") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let actual = (conversationTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !expected.isEmpty && expected != actual {
        emit(Result(ok: false, title: actual, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: nil, error: "当前打开的 Codex 会话不是登记的会话"))
        exit(0)
    }
    let focusedIndex = textAreas.firstIndex(where: { $0.focused })
    let nonEmptyIndices = textAreas.indices.filter { !textAreas[$0].text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    let fallbackIndex = nonEmptyIndices.first(where: { textAreas[$0].focused }) ?? nonEmptyIndices.max(by: { textAreas[$0].text.count < textAreas[$1].text.count })
    guard let index = focusedIndex ?? fallbackIndex ?? (textAreas.isEmpty ? nil : 0) else {
        emit(Result(ok: false, title: actual, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: nil, error: "找不到 Codex 输入框"))
        exit(0)
    }
    guard let button = sendButtonFor(textAreaElements[index]) else {
        emit(Result(ok: false, title: actual, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: nil, error: "找不到 Codex 发送按钮"))
        exit(0)
    }
    if !boolAttribute(button, kAXEnabledAttribute) {
        emit(Result(ok: false, title: actual, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: nil, error: "发送按钮不可用（可能额度已用完或正在生成）"))
        exit(0)
    }
    let status = AXUIElementPerformAction(button, kAXPressAction as CFString)
    if status != .success {
        emit(Result(ok: false, title: actual, text: nil, focused: false, attachments: [], attachmentsKnown: false, axTrusted: axTrusted, axError: axErrorName(status), error: "点击发送失败（AX 错误 \(axErrorName(status))）"))
        exit(0)
    }
    emit(Result(ok: true, title: actual, text: nil, focused: true, attachments: [], attachmentsKnown: true, axTrusted: axTrusted, axError: nil, error: nil))
    exit(0)
}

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
    attachmentsKnown: !textAreas.isEmpty && unresolvedRemovalControls == 0,
    axTrusted: axTrusted,
    axError: nil,
    error: nil
)
emit(result)
