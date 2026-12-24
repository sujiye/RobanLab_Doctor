import Foundation

/// 解析 text/event-stream：字节级按 `\n` 切行（兼容 \r\n），空行分帧，
/// 只取 `data:` 行，忽略注释（`: ping`）与 `id:` / `retry:` 行。
///
/// 注意：不能用 URLSession.AsyncBytes.lines —— 它不保留空行，会把相邻两帧的
/// data 拼在一起，导致 JSON 解析失败（demo 运行曾因此失败）。
enum SSE {
    static func dataPayloads(from bytes: URLSession.AsyncBytes) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var lineBuffer: [UInt8] = []
                    var dataLines: [String] = []

                    func flushFrame() {
                        if !dataLines.isEmpty {
                            continuation.yield(dataLines.joined(separator: "\n"))
                            dataLines.removeAll()
                        }
                    }

                    func handle(lineBytes: [UInt8]) {
                        guard let raw = String(bytes: lineBytes, encoding: .utf8) else { return }
                        let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                        if line.isEmpty {
                            flushFrame()
                            return
                        }
                        if line.hasPrefix(":") { return }
                        if line.hasPrefix("data:") {
                            var value = String(line.dropFirst(5))
                            if value.hasPrefix(" ") { value.removeFirst() }
                            dataLines.append(value)
                        }
                        // id: / retry: / event: 忽略
                    }

                    for try await byte in bytes {
                        if byte == 0x0A {
                            handle(lineBytes: lineBuffer)
                            lineBuffer.removeAll(keepingCapacity: true)
                        } else {
                            lineBuffer.append(byte)
                            if lineBuffer.count > 1_000_000 {
                                lineBuffer.removeAll(keepingCapacity: true)
                            }
                        }
                    }
                    if !lineBuffer.isEmpty {
                        handle(lineBytes: lineBuffer)
                    }
                    flushFrame()
                    continuation.finish()
                } catch {
                    if Task.isCancelled {
                        continuation.finish()
                    } else {
                        continuation.finish(throwing: error)
                    }
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
