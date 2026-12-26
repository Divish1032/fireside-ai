import AppKit
import Darwin
import Foundation
import WebKit

/// Tiny native macOS WKWebView launcher for Fireside.
/// Starts the local FastAPI backend on launch and terminates it cleanly on quit (0% idle compute).
final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var backendProcess: Process?
    var port: Int = 8765

    func pickPort() -> Int {
        if let envPort = ProcessInfo.processInfo.environment["FIRESIDE_PORT"], let p = Int(envPort), p > 1024 {
            return p
        }
        // Try default 8765 first, then fallback to next available local port if busy
        for candidate in [8765, 8766, 8767, 8768, 8769] {
            let sock = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            if sock < 0 { continue }
            defer { Darwin.close(sock) }
            var addr = sockaddr_in()
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = in_port_t(UInt16(candidate).bigEndian)
            addr.sin_addr.s_addr = inet_addr("127.0.0.1")
            let res = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if res == 0 {
                return candidate
            }
        }
        return 8765
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMainMenu()
        port = pickPort()

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 840), configuration: config)
        webView.uiDelegate = self

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Fireside"
        window.center()
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        startBackend()
        waitAndLoad(attempts: 30)
    }

    // Standard macOS menu bar so Cmd+C, Cmd+V, Cmd+X, Cmd+A, Cmd+Z, Cmd+Q, Cmd+R work everywhere in WKWebView!
    func buildMainMenu() {
        let mainMenu = NSMenu()

        // App menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Fireside", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit Fireside", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // Edit menu (enables Cut/Copy/Paste/Select All/Undo/Redo in all inputs & textareas)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redo)
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Delete", action: #selector(NSText.delete(_:)), keyEquivalent: "")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // View menu (Cmd+R reloads UI cleanly)
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(withTitle: "Reload Fireside", action: #selector(reloadPage), keyEquivalent: "r")
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        NSApp.mainMenu = mainMenu
    }

    @objc func reloadPage() {
        webView?.reload()
    }

    func projectRoot() -> String {
        if let envRoot = ProcessInfo.processInfo.environment["FIRESIDE_ROOT"], !envRoot.isEmpty {
            return envRoot
        }
        // Embedded at build time into Info.plist so /Applications/Fireside.app always finds the repo!
        if let plistRoot = Bundle.main.object(forInfoDictionaryKey: "FiresideProjectRoot") as? String, !plistRoot.isEmpty {
            return plistRoot
        }
        let bundleURL = Bundle.main.bundleURL
        let parent = bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        return parent.path
    }

    func startBackend() {
        let root = projectRoot()
        let uvicornPath = "\(root)/.venv/bin/uvicorn"
        guard FileManager.default.fileExists(atPath: uvicornPath) else {
            webView.loadHTMLString(
                "<html><body style='font-family:-apple-system;padding:40px;background:#121116;color:#f5f0ea;'>" +
                "<h2>Fireside needs one-time setup</h2>" +
                "<p>Run <code>./scripts/setup.sh</code> inside <code>\(root)</code>, then reopen Fireside.app.</p>" +
                "</body></html>",
                baseURL: nil
            )
            return
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: uvicornPath)
        proc.arguments = ["main:app", "--host", "127.0.0.1", "--port", "\(port)"]
        proc.currentDirectoryURL = URL(fileURLWithPath: "\(root)/backend")
        proc.standardOutput = Pipe()
        proc.standardError = Pipe()
        do {
            try proc.run()
            backendProcess = proc
        } catch {
            NSLog("Failed to launch backend: \(error)")
        }
    }

    func waitAndLoad(attempts: Int) {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/health") else { return }
        URLSession.shared.dataTask(with: url) { _, response, _ in
            if let http = response as? HTTPURLResponse, http.statusCode == 200 {
                DispatchQueue.main.async {
                    self.webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(self.port)")!))
                }
            } else if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    self.waitAndLoad(attempts: attempts - 1)
                }
            }
        }.resume()
    }

    // Grant microphone access cleanly inside WKWebView
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.grant)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = backendProcess, proc.isRunning {
            proc.terminate()
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
