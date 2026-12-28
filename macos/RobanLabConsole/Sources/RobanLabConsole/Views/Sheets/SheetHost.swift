import SwiftUI

struct SheetHost: View {
    @EnvironmentObject var app: AppState
    let kind: SheetKind

    var body: some View {
        Group {
            switch kind {
            case .connect:
                ConnectSheet()
            case .settings:
                SettingsSheet()
            case .model:
                ModelSheet()
            case .approval:
                ApprovalSheet()
            case .control:
                ControlSheet()
            case .confirmStop:
                ConfirmSheet(mode: .stop)
            case .confirmDisconnect:
                ConfirmSheet(mode: .disconnect)
            case .confirmClearKey:
                ConfirmSheet(mode: .clearKey)
            case .confirmResetSettings:
                ConfirmSheet(mode: .resetSettings)
            case .artifact:
                ArtifactSheet()
            case .caseDetail:
                CaseDetailSheet()
            case .codeRepair:
                CodeRepairSheet()
            }
        }
        .environment(\.palette, app.palette)
    }
}
