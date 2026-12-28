import SwiftUI

/// 极简 Markdown：移植自 client/public/js/util.js 的块级解析器。
enum MarkdownBlock: Identifiable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case list(items: [String], ordered: Bool)
    case code(lang: String, code: String)
    case quote([String])
    case table(header: [String], rows: [[String]])
    case rule

    var id: String {
        switch self {
        case .heading(let level, let text): return "h\(level)-\(text)"
        case .paragraph(let text): return "p-\(text.hashValue)"
        case .list(let items, let ordered): return "l-\(ordered)-\(items.joined().hashValue)"
        case .code(let lang, let code): return "c-\(lang)-\(code.hashValue)"
        case .quote(let lines): return "q-\(lines.joined().hashValue)"
        case .table(let header, let rows): return "t-\(header.joined().hashValue)-\(rows.count)"
        case .rule: return "rule-\(UUID().uuidString)"
        }
    }
}

enum MarkdownParser {
    static func parse(_ source: String) -> [MarkdownBlock] {
        let normalized = source.replacingOccurrences(of: "\r\n", with: "\n")
        var codeBlocks: [String] = []
        var text = ""
        var language: String?
        var buffer: [String] = []
        var inCode = false

        for line in normalized.components(separatedBy: "\n") {
            if line.hasPrefix("```") {
                if inCode {
                    codeBlocks.append(buffer.joined(separator: "\n"))
                    buffer.removeAll()
                    inCode = false
                    language = nil
                    text += "\u{0}BLOCK\(codeBlocks.count - 1)\u{0}\n"
                } else {
                    inCode = true
                    var lang = String(line.dropFirst(3))
                    if let space = lang.firstIndex(of: " ") { lang = String(lang[..<space]) }
                    language = lang.isEmpty ? "text" : lang
                }
                continue
            }
            if inCode {
                buffer.append(line)
            } else {
                text += line + "\n"
            }
        }
        if inCode && !buffer.isEmpty {
            codeBlocks.append(buffer.joined(separator: "\n"))
            text += "\u{0}BLOCK\(codeBlocks.count - 1)\u{0}\n"
        }

        let lines = text.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var index = 0
        var listType: Bool? // true = ordered

        func closeListIfNeeded() {
            listType = nil
        }

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if let match = trimmed.range(of: #"^\u{0}BLOCK\d+\u{0}$"#, options: .regularExpression) {
                let token = String(trimmed[match])
                if let numberRange = token.range(of: #"\d+"#, options: .regularExpression),
                   let number = Int(token[numberRange]), number < codeBlocks.count {
                    blocks.append(.code(lang: "text", code: codeBlocks[number]))
                }
                closeListIfNeeded()
                index += 1
                continue
            }

            if trimmed.isEmpty {
                closeListIfNeeded()
                index += 1
                continue
            }

            if let heading = line.range(of: #"^(#{1,4})\s+(.*)$"#, options: .regularExpression) {
                _ = heading
                let hashes = line.prefix(while: { $0 == "#" })
                let level = hashes.count
                let headingText = String(line.dropFirst(level)).trimmingCharacters(in: .whitespaces)
                blocks.append(.heading(level: level, text: headingText))
                closeListIfNeeded()
                index += 1
                continue
            }

            if line.range(of: #"^\s*([-*_])\1{2,}\s*$"#, options: .regularExpression) != nil {
                blocks.append(.rule)
                closeListIfNeeded()
                index += 1
                continue
            }

            // 表格：当前行含 |，下一行是分隔线
            if line.contains("|"), index + 1 < lines.count, isTableSeparator(lines[index + 1]) {
                let header = splitRow(line)
                index += 2
                var rows: [[String]] = []
                while index < lines.count, lines[index].contains("|"), !lines[index].trimmingCharacters(in: .whitespaces).isEmpty {
                    rows.append(splitRow(lines[index]))
                    index += 1
                }
                blocks.append(.table(header: header, rows: rows))
                closeListIfNeeded()
                continue
            }

            if line.range(of: #"^(?:>|&gt;)\s?"#, options: .regularExpression) != nil {
                var quote: [String] = []
                while index < lines.count,
                      lines[index].range(of: #"^(?:>|&gt;)\s?"#, options: .regularExpression) != nil {
                    quote.append(lines[index].replacingOccurrences(of: #"^(?:>|&gt;)\s?"#, with: "", options: .regularExpression))
                    index += 1
                }
                blocks.append(.quote(quote))
                closeListIfNeeded()
                continue
            }

            if let unordered = line.range(of: #"^\s*[-*+]\s+(.*)$"#, options: .regularExpression) {
                if listType != false, !blocks.isEmpty, case .list(var items, false) = blocks.last ?? .rule {
                    items.append(String(line[unordered]).replacingOccurrences(of: #"^\s*[-*+]\s+"#, with: "", options: .regularExpression))
                    blocks[blocks.count - 1] = .list(items: items, ordered: false)
                } else {
                    let item = String(line[unordered]).replacingOccurrences(of: #"^\s*[-*+]\s+"#, with: "", options: .regularExpression)
                    blocks.append(.list(items: [item], ordered: false))
                }
                listType = false
                index += 1
                continue
            }
            if let ordered = line.range(of: #"^\s*\d+[.)]\s+(.*)$"#, options: .regularExpression) {
                if listType != true, !blocks.isEmpty, case .list(var items, true) = blocks.last ?? .rule {
                    items.append(String(line[ordered]).replacingOccurrences(of: #"^\s*\d+[.)]\s+"#, with: "", options: .regularExpression))
                    blocks[blocks.count - 1] = .list(items: items, ordered: true)
                } else {
                    let item = String(line[ordered]).replacingOccurrences(of: #"^\s*\d+[.)]\s+"#, with: "", options: .regularExpression)
                    blocks.append(.list(items: [item], ordered: true))
                }
                listType = true
                index += 1
                continue
            }

            // 段落：合并连续普通行
            var paragraph = [line]
            index += 1
            while index < lines.count {
                let next = lines[index]
                if next.trimmingCharacters(in: .whitespaces).isEmpty { break }
                if isBlockStart(next, nextLine: index + 1 < lines.count ? lines[index + 1] : nil) { break }
                paragraph.append(next)
                index += 1
            }
            blocks.append(.paragraph(paragraph.joined(separator: "\n")))
        }
        return blocks
    }

    private static func isTableSeparator(_ line: String) -> Bool {
        line.range(of: #"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$"#, options: .regularExpression) != nil
    }

    private static func isBlockStart(_ line: String, nextLine: String?) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return true }
        if line.range(of: #"^#{1,4}\s+"#, options: .regularExpression) != nil { return true }
        if line.range(of: #"^\s*([-*_])\1{2,}\s*$"#, options: .regularExpression) != nil { return true }
        if line.range(of: #"^(?:>|&gt;)\s?"#, options: .regularExpression) != nil { return true }
        if line.range(of: #"^\s*[-*+]\s+"#, options: .regularExpression) != nil { return true }
        if line.range(of: #"^\s*\d+[.)]\s+"#, options: .regularExpression) != nil { return true }
        if line.contains("\u{0}BLOCK") { return true }
        if line.contains("|"), let nextLine, isTableSeparator(nextLine) { return true }
        return false
    }

    private static func splitRow(_ line: String) -> [String] {
        var text = line.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("|") { text.removeFirst() }
        if text.hasSuffix("|") { text.removeLast() }
        return text
            .replacingOccurrences(of: "\\|", with: "\u{1}")
            .components(separatedBy: "|")
            .map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\u{1}", with: "|") }
    }
}

struct MarkdownView: View {
    @Environment(\.palette) private var palette
    let source: String

    init(_ source: String) {
        self.source = source
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(MarkdownParser.parse(source)) { block in
                blockView(block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(inline(text))
                .font(.system(size: [22.0, 18.0, 15.5, 13.5][min(level, 4) - 1], weight: .bold))
                .foregroundStyle(palette.text)
                .padding(.top, level <= 2 ? 6 : 3)
        case .paragraph(let text):
            Text(inline(text))
                .font(.system(size: 12.5))
                .foregroundStyle(palette.text)
                .lineSpacing(3)
                .textSelection(.enabled)
        case .list(let items, let ordered):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .top, spacing: 7) {
                        Text(ordered ? "\(index + 1)." : "•")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(palette.muted)
                            .frame(width: 16, alignment: .trailing)
                        Text(inline(item))
                            .font(.system(size: 12.5))
                            .foregroundStyle(palette.text)
                            .textSelection(.enabled)
                    }
                }
            }
        case .code(_, let code):
            ScrollView(.horizontal, showsIndicators: true) {
                Text(code)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(palette.terminalText)
                    .padding(10)
                    .textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.terminalBg, in: Radii.shape(Radii.small))
            .clipShape(Radii.shape(Radii.small))
            .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
        case .quote(let lines):
            HStack(spacing: 8) {
                Capsule().fill(palette.accent).frame(width: 3).padding(.vertical, 2)
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        Text(inline(line))
                            .font(.system(size: 12))
                            .foregroundStyle(palette.muted)
                    }
                }
            }
            .padding(.vertical, 2)
        case .table(let header, let rows):
            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            Text(inline(cell))
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(palette.muted)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 6)
                                .frame(minWidth: 90, maxWidth: 280, alignment: .leading)
                        }
                    }
                    .background(palette.panelAlt)
                    Rectangle().fill(palette.line).frame(height: 1)
                    ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, row in
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(inline(cell))
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(palette.text)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 6)
                                    .frame(minWidth: 90, maxWidth: 280, alignment: .leading)
                                    .textSelection(.enabled)
                            }
                        }
                        if rowIndex < rows.count - 1 {
                            Rectangle().fill(palette.line.opacity(0.6)).frame(height: 1)
                        }
                    }
                }
            }
            .clipShape(Radii.shape(Radii.small))
            .overlay(Radii.shape(Radii.small).stroke(palette.line, lineWidth: 1))
        case .rule:
            Rectangle().fill(palette.line).frame(height: 1)
        }
    }

    private func inline(_ text: String) -> AttributedString {
        if let attributed = try? AttributedString(
            markdown: text,
            options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            return attributed
        }
        return AttributedString(text)
    }
}
