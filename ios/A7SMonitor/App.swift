import SwiftUI
import UIKit
import WebKit

@main
struct A7SMonitorApp: App {
    var body: some Scene {
        WindowGroup {
            MonitorView()
                .ignoresSafeArea()
                .statusBarHidden()
                .persistentSystemOverlays(.hidden)
                .preferredColorScheme(.dark)
                .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        }
    }
}

struct MonitorView: UIViewRepresentable {
    func makeCoordinator() -> Bridge { Bridge() }

    func makeUIView(context: Context) -> WKWebView {
        let bridge = context.coordinator
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(bridge, forURLScheme: "monitor")
        config.userContentController.add(bridge, name: "store")
        config.userContentController.add(bridge, name: "media")
        config.allowsInlineMediaPlayback = true
        // Saved settings are valid JSON, so they can be handed to the page as they are.
        config.userContentController.addUserScript(WKUserScript(
            source: "window.__store = \(bridge.savedSettings);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.uiDelegate = bridge
        view.load(URLRequest(url: URL(string: "monitor://app/index.html")!))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
