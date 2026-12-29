import Foundation
import Darwin

/// 由 App 代起本地 Node 服务（node client/server.js）。
/// Finder 双击启动时 PATH 很精简，因此按常见位置解析 node；实在找不到时退回登录 shell。
enum ServerLauncher {
    static var process: Process?

    static func launch(repoPath: String, serverURL: String, extraEnvironment: [String: String] = [:]) throws {
        let repoURL = URL(fileURLWithPath: repoPath)
        let serverJS = repoURL.appendingPathComponent("client/server.js")
        guard FileManager.default.fileExists(atPath: serverJS.path) else {
            throw NSError(
                domain: "RobanLab",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "仓库路径下没有 client/server.js：\(serverJS.path)"]
            )
        }
        var port = 8790
        if let url = URL(string: serverURL), let urlPort = url.port {
            port = urlPort
        }

        var environment = ProcessInfo.processInfo.environment
        environment["CLIENT_PORT"] = String(port)
        environment["CLIENT_HOST"] = "127.0.0.1"
        for (key, value) in extraEnvironment {
            environment[key] = value
        }

        let process = Process()
        if let node = findNode() {
            process.executableURL = URL(fileURLWithPath: node)
            process.arguments = ["client/server.js"]
        } else {
            // 兜底：登录交互 shell 能拿到 nvm / fnm 等写在 ~/.zshrc 里的 PATH。
            process.executableURL = URL(fileURLWithPath: "/bin/zsh")
            process.arguments = ["-lic", "exec node client/server.js"]
        }
        process.currentDirectoryURL = repoURL
        process.environment = environment
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        Self.process = process
    }

    static func findNode() -> String? {
        let candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            NSHomeDirectory() + "/.volta/bin/node",
            NSHomeDirectory() + "/.local/bin/node"
        ]
        for candidate in candidates where FileManager.default.isExecutableFile(atPath: candidate) {
            return candidate
        }
        let nvmRoot = NSHomeDirectory() + "/.nvm/versions/node"
        if let versions = try? FileManager.default.contentsOfDirectory(atPath: nvmRoot) {
            for version in versions.sorted().reversed() where !version.hasPrefix(".") {
                let path = nvmRoot + "/" + version + "/bin/node"
                if FileManager.default.isExecutableFile(atPath: path) {
                    return path
                }
            }
        }
        return nil
    }

    static func ping(baseURL: URL) async -> Bool {
        var request = URLRequest(url: baseURL.appendingPathComponent("/api/status"))
        request.timeoutInterval = 2
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            return (response as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    // MARK: - 退出清理

    /// 结束由本 App 启动的 node 服务；手动启动的实例不受影响。
    static func stopLaunchedServer() {
        guard let process = process else { return }
        Self.process = nil
        guard process.isRunning else { return }
        process.terminate()
        let deadline = Date().addingTimeInterval(2)
        while process.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if process.isRunning {
            kill(process.processIdentifier, SIGKILL)
        }
    }

    /// 退出前尽量取消正在运行的任务：让服务端先杀掉 adapter 子进程，避免留下孤儿进程。
    static func cancelActiveRunIfAny(baseURL: URL) {
        var statusRequest = URLRequest(url: baseURL.appendingPathComponent("/api/status"))
        statusRequest.timeoutInterval = 2
        guard let data = syncData(statusRequest),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let active = object["activeRun"] as? [String: Any],
              let runID = active["id"] as? String
        else { return }

        var cancel = URLRequest(url: baseURL.appendingPathComponent("/api/runs/\(runID)/cancel"))
        cancel.httpMethod = "POST"
        cancel.httpBody = Data("{}".utf8)
        cancel.setValue("application/json", forHTTPHeaderField: "Content-Type")
        cancel.timeoutInterval = 2
        _ = syncData(cancel)
        // 给服务端一点时间杀掉 adapter 并结束子进程。
        Thread.sleep(forTimeInterval: 0.3)
    }

    /// 退出流程不能使用 async/await，这里用信号量做同步请求。
    private static func syncData(_ request: URLRequest) -> Data? {
        var result: Data?
        let semaphore = DispatchSemaphore(value: 0)
        let task = URLSession.shared.dataTask(with: request) { data, _, _ in
            result = data
            semaphore.signal()
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + 2.5)
        task.cancel()
        return result
    }
}
