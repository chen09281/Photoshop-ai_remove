import AppKit
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    weak var appState: AppState?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        Task { @MainActor in
            appState?.shutdownAll()
        }
    }
}

@main
struct LocalGenStudioApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var appState = AppState()

    var body: some Scene {
        WindowGroup("LocalGen Studio · 本地 AI 修图引擎", id: "main") {
            MainWindowView(state: appState)
                .onAppear {
                    delegate.appState = appState
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1020, height: 680)

        MenuBarExtra {
            MenuBarPopoverView(state: appState)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: appState.isServerRunning ? "sparkles" : "sparkle")
            }
        }
        .menuBarExtraStyle(.window)
    }
}
