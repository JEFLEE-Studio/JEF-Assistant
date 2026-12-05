import AppKit
import CoreGraphics
import Darwin
import Foundation
import Security

private let service = "studio.jeflee.assistant.public"

func keychainKey(_ account: String, create: Bool) -> Data? {
    guard account.count == 64, account.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
    let identity: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                  kSecAttrService as String: service,
                                  kSecAttrAccount as String: account]
    var lookup = identity
    lookup[kSecReturnData as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    func read() -> (OSStatus, Data?) {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        return (status, result as? Data)
    }
    let (status, existing) = read()
    if status == errSecSuccess { return existing }
    guard status == errSecItemNotFound, create else { return nil }
    var key = Data(count: 32)
    let randomStatus = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
    guard randomStatus == errSecSuccess else { return nil }
    var item = identity
    item[kSecValueData as String] = key
    let added = SecItemAdd(item as CFDictionary, nil)
    if added == errSecDuplicateItem { return read().1 }
    return added == errSecSuccess ? key : nil
}

func sessionState() -> (ready: Bool, locked: Bool) {
    let (status, session) = CGSessionCopyCurrentDictionary().map { (true, $0 as NSDictionary) } ?? (false, NSDictionary())
    guard status, session["kCGSSessionOnConsoleKey"] as? Bool == true,
          session["kCGSSessionLoginDoneKey"] as? Bool == true,
          let uid = session["kCGSSessionUserIDKey"] as? NSNumber,
          uid.uint32Value == getuid() else { return (false, true) }
    return (true, session["CGSSessionScreenIsLocked"] as? Bool ?? false)
}

func emitState(_ state: (ready: Bool, locked: Bool)) {
    print("{\"ready\":\(state.ready),\"locked\":\(state.locked)}")
    fflush(stdout)
}

func monitorSession(_ owner: Int32) {
    var suspended = false
    var eventLocked = false
    let workspace = NSWorkspace.shared.notificationCenter
    let distributed = DistributedNotificationCenter.default()
    let _ = workspace.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
        suspended = true
        emitState((true, true))
    }
    let _ = workspace.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in suspended = false }
    let _ = distributed.addObserver(forName: Notification.Name("com.apple.screenIsLocked"), object: nil, queue: .main) { _ in
        eventLocked = true
        emitState((true, true))
    }
    let _ = distributed.addObserver(forName: Notification.Name("com.apple.screenIsUnlocked"), object: nil, queue: .main) { _ in eventLocked = false }
    func report() {
        if kill(owner, 0) != 0 { exit(0) }
        let state = sessionState()
        emitState((state.ready, suspended || eventLocked || state.locked))
    }
    report()
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in report() }
    RunLoop.main.run()
}

@MainActor final class Launcher: NSObject, NSApplicationDelegate {
    var server: Process?
    var status: NSStatusItem?
    var ready = false
    let token = UUID().uuidString
    let url = URL(string: "http://127.0.0.1:4783/")!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "JEF"
        let menu = NSMenu()
        let show = NSMenuItem(title: "打开 JEF Assistant", action: #selector(openBrowser), keyEquivalent: "")
        show.target = self
        menu.addItem(show)
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出 JEF Assistant", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu
        status = item

        do {
            guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
            let root = resources.appendingPathComponent("app", isDirectory: true)
            let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            let data = support.appendingPathComponent("JEF Assistant", isDirectory: true)
            try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let worker = Process()
            worker.executableURL = resources.appendingPathComponent("node")
            worker.arguments = ["server.mjs"]
            worker.currentDirectoryURL = root
            var env = ProcessInfo.processInfo.environment
            for key in ["NODE_OPTIONS", "NODE_PATH", "PULSE_DATA_DIR", "PULSE_PORT"] { env.removeValue(forKey: key) }
            env["PULSE_DATA_DIR"] = data.path
            env["PULSE_PORT"] = "4783"
            env["PULSE_PARENT_PID"] = String(getpid())
            env["PULSE_DESKTOP_TOKEN"] = token
            worker.environment = env
            worker.standardOutput = FileHandle.nullDevice
            worker.standardError = FileHandle.nullDevice
            try worker.run()
            server = worker
            Task { await waitForServer() }
        } catch { fail("无法启动本机服务。请确认运行的是与你的 Mac 芯片匹配的版本。") }
    }

    func waitForServer() async {
        let health = URL(string: "api/distribution?host=1", relativeTo: url)!
        var request = URLRequest(url: health, timeoutInterval: 0.75)
        request.setValue(token, forHTTPHeaderField: "X-Pulse-Token")
        for _ in 0..<75 {
            guard server?.isRunning == true else { break }
            if let (_, response) = try? await URLSession.shared.data(for: request),
               (response as? HTTPURLResponse)?.statusCode == 200 {
                ready = true
                openBrowser()
                return
            }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        fail("本机服务没有启动。请检查其他程序是否占用了 4783 端口。")
    }

    func fail(_ message: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "JEF Assistant 无法启动"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    @objc func openBrowser() {
        if ready { NSWorkspace.shared.open(url) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openBrowser()
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if server?.isRunning == true { server?.terminate() }
    }
}

let arguments = CommandLine.arguments
if arguments.count >= 3 && arguments[1] == "--keychain-key" {
    guard let data = keychainKey(arguments[2], create: arguments.contains("--create")), data.count == 32 else { exit(1) }
    print(data.base64EncodedString())
} else if arguments.count == 3 && arguments[1] == "--monitor-session", let owner = Int32(arguments[2]), owner > 1 {
    monitorSession(owner)
} else if arguments.contains("--version") {
    print(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "JEF Assistant")
} else {
    MainActor.assumeIsolated {
        let app = NSApplication.shared
        let delegate = Launcher()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }
}
