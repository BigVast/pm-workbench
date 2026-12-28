import Cocoa
import Darwin
import UniformTypeIdentifiers

// 产品工作台 macOS 启动器
// 职责：起一个只监听 127.0.0.1 的极简静态文件服务，自动打开默认浏览器。
// 所有业务数据都在云端，这里只负责把本地静态页面送进浏览器。

private let mimeTypes: [String: String] = [
    "html": "text/html; charset=utf-8",
    "htm": "text/html; charset=utf-8",
    "js": "application/javascript; charset=utf-8",
    "mjs": "application/javascript; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "json": "application/json; charset=utf-8",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "svg": "image/svg+xml",
    "ico": "image/x-icon",
    "webp": "image/webp",
    "woff": "font/woff",
    "woff2": "font/woff2",
    "ttf": "font/ttf",
    "txt": "text/plain; charset=utf-8",
    "md": "text/markdown; charset=utf-8"
]

final class LocalServer {
    private let root: String
    private var listenFd: Int32 = -1
    private let workQueue = DispatchQueue(label: "com.bigvast.pmworkbench.http", attributes: .concurrent)
    private(set) var port: UInt16 = 0

    init(root: String) {
        self.root = root
    }

    func start() throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "pmworkbench", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法创建本地服务套接字"])
        }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0 else {
            close(fd)
            throw NSError(domain: "pmworkbench", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法绑定本地端口"])
        }
        guard listen(fd, 64) == 0 else {
            close(fd)
            throw NSError(domain: "pmworkbench", code: 3, userInfo: [NSLocalizedDescriptionKey: "无法监听本地端口"])
        }

        var bound = sockaddr_in()
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &bound) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(fd, $0, &len)
            }
        }
        port = UInt16(bigEndian: bound.sin_port)
        listenFd = fd

        DispatchQueue.global().async { [weak self] in
            while true {
                var client = sockaddr_in()
                var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
                let cfd = withUnsafeMutablePointer(to: &client) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        accept(fd, $0, &clientLen)
                    }
                }
                if cfd < 0 { continue }
                self?.workQueue.async { [weak self] in
                    self?.serve(cfd)
                }
            }
        }
    }

    private func serve(_ fd: Int32) {
        defer { close(fd) }

        var buffer = [UInt8](repeating: 0, count: 8192)
        let n = recv(fd, &buffer, buffer.count, 0)
        guard n > 0 else { return }
        let request = String(decoding: buffer[0..<n], as: UTF8.self)
        let firstLine = request.split(separator: "\r\n", maxSplits: 1, omittingEmptySubsequences: true).first ?? ""
        let parts = firstLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendText(fd, status: "400 Bad Request", type: "text/plain; charset=utf-8", body: "bad request")
            return
        }

        var path = String(parts[1])
        if let q = path.firstIndex(of: "?") { path = String(path[..<q]) }
        if let h = path.firstIndex(of: "#") { path = String(path[..<h]) }
        path = path.removingPercentEncoding ?? path
        if path.isEmpty || path == "/" { path = "/index.html" }

        let segments = path.split(separator: "/").map(String.init)
        let safeSegments = segments.filter { $0 != ".." && $0 != "." && !$0.isEmpty }
        guard !safeSegments.isEmpty else {
            sendText(fd, status: "404 Not Found", type: "text/plain; charset=utf-8", body: "not found")
            return
        }

        let filePath = safeSegments.reduce(root) { partial, seg in
            (partial as NSString).appendingPathComponent(seg)
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: filePath, isDirectory: &isDir), !isDir.boolValue else {
            sendText(fd, status: "404 Not Found", type: "text/plain; charset=utf-8", body: "not found")
            return
        }
        guard let data = FileManager.default.contents(atPath: filePath) else {
            sendText(fd, status: "403 Forbidden", type: "text/plain; charset=utf-8", body: "forbidden")
            return
        }

        let ext = (filePath as NSString).pathExtension.lowercased()
        let type = mimeTypes[ext] ?? "application/octet-stream"
        let header = "HTTP/1.1 200 OK\r\n" +
            "Content-Type: \(type)\r\n" +
            "Content-Length: \(data.count)\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        var payload = Data(header.utf8)
        payload.append(data)
        payload.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            _ = send(fd, base, raw.count, 0)
        }
    }

    private func sendText(_ fd: Int32, status: String, type: String, body: String) {
        let bodyData = Data(body.utf8)
        let header = "HTTP/1.1 \(status)\r\n" +
            "Content-Type: \(type)\r\n" +
            "Content-Length: \(bodyData.count)\r\n" +
            "Connection: close\r\n\r\n"
        var payload = Data(header.utf8)
        payload.append(bodyData)
        payload.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            _ = send(fd, base, raw.count, 0)
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var server: LocalServer?
    private var appURL: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()

        guard let resourcePath = Bundle.main.resourcePath else {
            fail("应用资源目录缺失，请重新安装。")
            return
        }
        let siteRoot = (resourcePath as NSString).appendingPathComponent("app")
        guard FileManager.default.fileExists(atPath: (siteRoot as NSString).appendingPathComponent("index.html")) else {
            fail("找不到 index.html，安装包可能不完整。")
            return
        }

        let s = LocalServer(root: siteRoot)
        do {
            try s.start()
        } catch {
            fail("本地服务启动失败：\(error.localizedDescription)")
            return
        }
        server = s
        if let url = URL(string: "http://127.0.0.1:\(s.port)/") {
            appURL = url
            print("PMWorkbench listening on \(url.absoluteString)")
            fflush(stdout)
            if ProcessInfo.processInfo.environment["PMW_NO_OPEN"] != "1" {
                NSWorkspace.shared.open(url)
            }
        }
    }

    // 点 Dock 图标时重新打开页面（用户关掉标签页后不用重新启动应用）
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if let url = appURL {
            NSWorkspace.shared.open(url)
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    private func buildMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "重新打开页面", action: #selector(openAgain), keyEquivalent: "r")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 产品工作台", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        NSApp.mainMenu = mainMenu
    }

    @objc private func openAgain() {
        if let url = appURL {
            NSWorkspace.shared.open(url)
        }
    }

    private func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "产品工作台无法启动"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.addButton(withTitle: "退出")
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
