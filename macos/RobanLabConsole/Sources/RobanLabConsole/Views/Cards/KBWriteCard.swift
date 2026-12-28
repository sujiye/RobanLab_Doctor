import SwiftUI

// MARK: - 知识库写入

struct KBWriteCardView: View {
    @EnvironmentObject var app: AppState
    @Environment(\.palette) private var palette
    let result: RunData

    var body: some View {
        if let write = result.kbWrite {
            let skipped = write.skipped == true
            ResultCard(
                symbol: "book",
                tone: "violet",
                title: "知识库经验",
                sub: skipped ? "本次未写入" : "成功/失败经验已记录（写入前自动 IP 脱敏）",
                tools: AnyView(
                    Button("查看") { app.navigate(.kb) }
                        .btn(.ghost, small: true)
                )
            ) {
                if skipped {
                    CalloutView(tone: "info", text: write.reason ?? "本次没有写入知识库。", symbol: "info.circle")
                } else {
                    VStack(spacing: 4) {
                        KVRow(key: "新增事件", value: "\(write.eventsWritten ?? 0)", mono: true)
                        KVRow(key: "新案例", value: "\(write.casesWritten ?? 0)", mono: true)
                        KVRow(key: "更新案例", value: "\(write.casesUpdated ?? 0)", mono: true)
                    }
                }
            }
        }
    }
}
