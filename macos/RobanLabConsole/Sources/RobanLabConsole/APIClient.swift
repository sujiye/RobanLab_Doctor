import Foundation

struct APIError: LocalizedError {
    let message: String
    let status: Int?
    let code: String?
    /// 服务端错误响应里的完整 JSON（例如 /api/connect 409 附带的 oldFingerprints/newFingerprints）。
    let payload: JSONValue?

    init(message: String, status: Int?, code: String?, payload: JSONValue? = nil) {
        self.message = message
        self.status = status
        self.code = code
        self.payload = payload
    }

    var errorDescription: String? { message }

    subscript(key: String) -> JSONValue? { payload?.objectValue?[key] }
}

/// 与 client/server.js 通信的原生客户端：同源白名单 API + SSE。
final class APIClient {
    private(set) var baseURL: URL
    private let jsonSession: URLSession
    private let streamSession: URLSession
    /// 自主 Agent 的 /api/code/diagnose 与 /api/code/generate-fix 服务端最多跑 6 轮模型调用
    /// （每轮单调用 90s）加远端 SSH 检查，中途不返回任何字节；超时必须远大于普通 JSON 请求。
    private let agentSession: URLSession
    /// 标准运动测试执行（同步长 POST，可被 /api/motion/cancel 中止）单独用 5 分钟超时。
    private let motionSession: URLSession
    /// 多机只读对比/修复可能串行执行多轮 SSH 探测与复检，单独用长超时（与 Windows 端一致）。
    private let fleetSession: URLSession
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    init(baseURL: URL) {
        self.baseURL = baseURL
        let jsonConfig = URLSessionConfiguration.ephemeral
        // 远端 /api/code/* 会串行执行多次 SSH（inspect/预检/写入/复检），单次可达 25s；
        // 超时留足余量，避免服务端已完成写入而客户端提前报错。
        jsonConfig.timeoutIntervalForRequest = 120
        jsonConfig.timeoutIntervalForResource = 300
        jsonConfig.waitsForConnectivity = false
        jsonSession = URLSession(configuration: jsonConfig)

        let streamConfig = URLSessionConfiguration.ephemeral
        streamConfig.timeoutIntervalForRequest = 300
        streamConfig.timeoutIntervalForResource = 3600
        streamConfig.waitsForConnectivity = false
        streamSession = URLSession(configuration: streamConfig)

        let agentConfig = URLSessionConfiguration.ephemeral
        agentConfig.timeoutIntervalForRequest = 600
        agentConfig.timeoutIntervalForResource = 900
        agentConfig.waitsForConnectivity = false
        agentSession = URLSession(configuration: agentConfig)

        let motionConfig = URLSessionConfiguration.ephemeral
        motionConfig.timeoutIntervalForRequest = 300
        motionConfig.timeoutIntervalForResource = 360
        motionConfig.waitsForConnectivity = false
        motionSession = URLSession(configuration: motionConfig)

        let fleetConfig = URLSessionConfiguration.ephemeral
        fleetConfig.timeoutIntervalForRequest = 4200
        fleetConfig.timeoutIntervalForResource = 4500
        fleetConfig.waitsForConnectivity = false
        fleetSession = URLSession(configuration: fleetConfig)
    }

    func updateBaseURL(_ url: URL) {
        baseURL = url
    }

    // MARK: - URL

    private func makeURL(_ path: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        if !query.isEmpty { components?.queryItems = query }
        return components?.url ?? baseURL
    }

    func imageURL(path: String) -> URL {
        makeURL("/api/image", query: [URLQueryItem(name: "path", value: path)])
    }

    // MARK: - 基础请求

    private func makeRequest(_ path: String, method: String, query: [URLQueryItem] = [], body: Data? = nil) -> URLRequest {
        var request = URLRequest(url: makeURL(path, query: query))
        request.httpMethod = method
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func parseError(_ data: Data, status: Int?) -> APIError {
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            var message = (object["error"] as? String) ?? "请求失败（HTTP \(status ?? 0)）"
            // /api/connect 的 SSH 失败会附带 stderrTail（已脱敏），与网页端一样拼进提示。
            if let tail = object["stderrTail"] as? [String] {
                let text = tail.filter { !$0.isEmpty }.joined(separator: " / ")
                if !text.isEmpty { message += "（\(text)）" }
            }
            let code = object["code"] as? String
            let payload = try? JSONDecoder().decode(JSONValue.self, from: data)
            return APIError(message: message, status: status, code: code, payload: payload)
        }
        return APIError(message: "请求失败（HTTP \(status ?? 0)）", status: status, code: nil)
    }

    private func send<T: Decodable>(_ request: URLRequest, using session: URLSession? = nil) async throws -> T {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await (session ?? jsonSession).data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw APIError(message: "请求已取消", status: nil, code: nil)
        } catch let error as URLError where error.code == .timedOut {
            throw APIError(
                message: "请求超时：本地服务可能仍在执行，请稍后刷新确认，不要重复提交",
                status: nil,
                code: "CLIENT_TIMEOUT"
            )
        } catch {
            throw APIError(message: "无法连接本地客户端服务，请确认 node client/server.js 仍在运行", status: nil, code: nil)
        }
        let http = response as? HTTPURLResponse
        let status = http?.statusCode
        if let status, !(200...299).contains(status) {
            throw parseError(data, status: status)
        }
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           object["ok"] as? Bool == false {
            throw parseError(data, status: status)
        }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw APIError(message: "响应格式错误：\(error.localizedDescription)", status: status, code: nil)
        }
    }

    // MARK: - GET / POST

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        try await send(makeRequest(path, method: "GET", query: query))
    }

    func post<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try encoder.encode(body)
        return try await send(makeRequest(path, method: "POST", body: data))
    }

    /// 服务端自主 Agent 的长耗时接口（/api/code/diagnose、/api/code/generate-fix）：
    /// 用更长的超时单独发送，避免客户端先超时、服务端其实还在跑。
    func postAgent<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try encoder.encode(body)
        return try await send(makeRequest(path, method: "POST", body: data), using: agentSession)
    }

    func post<T: Decodable>(_ path: String) async throws -> T {
        try await send(makeRequest(path, method: "POST", body: Data("{}".utf8)))
    }

    func delete<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        try await send(makeRequest(path, method: "DELETE", query: query))
    }

    /// 标准运动测试执行：同步等待整个用例完成（或取消返回），使用 300s 超时会话。
    func postMotion<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try encoder.encode(body)
        return try await send(makeRequest(path, method: "POST", body: data), using: motionSession)
    }

    /// 多机只读对比/修复：SSH 轮次多、耗时长，使用与 Windows 端对齐的长超时会话。
    func postFleet<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try encoder.encode(body)
        return try await send(makeRequest(path, method: "POST", body: data), using: fleetSession)
    }

    /// 原始响应 GET（例如 /api/fleet/export?format=csv 返回 text/csv + BOM）。
    func getRaw(_ path: String, query: [URLQueryItem] = []) async throws -> Data {
        let request = makeRequest(path, method: "GET", query: query)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await jsonSession.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw APIError(message: "请求已取消", status: nil, code: nil)
        } catch let error as URLError where error.code == .timedOut {
            throw APIError(message: "请求超时：本地服务可能仍在执行，请稍后刷新确认，不要重复提交", status: nil, code: "CLIENT_TIMEOUT")
        } catch {
            throw APIError(message: "无法连接本地客户端服务，请确认 node client/server.js 仍在运行", status: nil, code: nil)
        }
        let status = (response as? HTTPURLResponse)?.statusCode
        if let status, !(200...299).contains(status) {
            throw parseError(data, status: status)
        }
        // JSON 错误（{ok:false}）仍按错误解析；CSV 等原始文本直接返回全部字节（含 BOM）。
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           object["ok"] as? Bool == false {
            throw parseError(data, status: status)
        }
        return data
    }

    // MARK: - SSE：运行事件

    func runEvents(runID: String) -> AsyncThrowingStream<RunEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let request = self.makeRequest("/api/runs/\(runID)/events", method: "GET")
                    let (bytes, response) = try await self.streamSession.bytes(for: request)
                    try await self.checkStreamStatus(bytes: bytes, response: response)
                    for try await payload in SSE.dataPayloads(from: bytes) {
                        guard let data = payload.data(using: .utf8) else { continue }
                        // 单个事件字段与客户端模型不一致时不应让整条运行事件流报错断开：
                        // 跳过该帧继续消费，后续 run-end 仍可正常收尾（subscribeRun 另有 /api/runs/{id} 兜底）。
                        guard let event = try? self.decoder.decode(RunEvent.self, from: data) else { continue }
                        continuation.yield(event)
                        if event.type == "run-end" { break }
                    }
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

    /// 事件流异常结束/缺少 run-end 时，用 GET /api/runs/{id} 核对服务端真实终态。
    /// 返回合成的 run-end 事件；服务端仍在运行或不可达时返回 nil。
    func reconcileRunEnd(runID: String) async -> RunEvent? {
        struct RunStatusProbe: Decodable {
            var status: String?
            var error: String?
        }
        guard let probe: RunStatusProbe = try? await get("/api/runs/\(runID)"),
              let status = probe.status, status != "running" else { return nil }
        var fields: [String: Any] = [
            "type": "run-end",
            "ok": status == "completed",
            "status": status
        ]
        if let error = probe.error, !error.isEmpty { fields["error"] = error }
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return nil }
        return try? decoder.decode(RunEvent.self, from: data)
    }

    // MARK: - SSE：模型对话

    func chat(_ body: ChatRequestBody) -> AsyncThrowingStream<ChatEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let requestBody = try self.encoder.encode(body)
                    var request = self.makeRequest("/api/chat", method: "POST", body: requestBody)
                    request.timeoutInterval = 130
                    let (bytes, response) = try await self.streamSession.bytes(for: request)
                    try await self.checkStreamStatus(bytes: bytes, response: response)
                    for try await payload in SSE.dataPayloads(from: bytes) {
                        guard let data = payload.data(using: .utf8) else { continue }
                        let event = try self.decoder.decode(ChatEvent.self, from: data)
                        continuation.yield(event)
                        if event.type == "done" { break }
                    }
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

    /// 流式响应非法状态码时，把响应体读出来转成 APIError。
    private func checkStreamStatus(bytes: URLSession.AsyncBytes, response: URLResponse) async throws {
        guard let http = response as? HTTPURLResponse else { return }
        if (200...299).contains(http.statusCode) { return }
        var buffer = Data()
        do {
            for try await byte in bytes {
                buffer.append(byte)
                if buffer.count > 64 * 1024 { break }
            }
        } catch { /* ignore */ }
        throw parseError(buffer, status: http.statusCode)
    }
}
