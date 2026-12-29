import SwiftUI
import Security
import WebKit
import Vision
import ImageIO
import CoreImage
import UniformTypeIdentifiers
import Photos

@main
struct YingyeApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView().ignoresSafeArea()
        }
    }
}

final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    weak var webView: WKWebView?
    private let rawQueue = DispatchQueue(label: "yingye.raw")
    private var rawFrame: CIImage?
    private lazy var rawContext = CIContext(options: [.cacheIntermediates: false])

    // Keep the decoded source native and send only the requested scanlines.
    private func rawRequest(_ action: String, _ payload: [String: Any]) -> [String: Any] {
        if action == "rawClose" {
            rawFrame = nil
            rawContext.clearCaches()
            return ["ok": true]
        }
        if action == "rawOpen" {
            rawFrame = nil
            guard let b64 = payload["b64"] as? String,
                  let data = Data(base64Encoded: b64),
                  let image = CIImage(data: data, options: [.applyOrientationProperty: true]),
                  image.extent.width > 0, image.extent.height > 0,
                  image.extent.width <= 65535, image.extent.height <= 65535 else { return ["ok": false] }
            rawFrame = image
            return ["ok": true, "width": Int(image.extent.width), "height": Int(image.extent.height)]
        }
        guard let image = rawFrame, let top = payload["top"] as? Int,
              let count = payload["count"] as? Int, top >= 0, count > 0, count <= 512,
              top <= Int(image.extent.height)-count,
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return ["ok": false] }
        let row = Int(image.extent.width)*8
        let rect = CGRect(x: image.extent.minX, y: image.extent.maxY-CGFloat(top+count),
                          width: image.extent.width, height: CGFloat(count))
        var pixels = Data(count: count*row)
        pixels.withUnsafeMutableBytes { (buffer: UnsafeMutableRawBufferPointer) in
            rawContext.render(image, toBitmap: buffer.baseAddress!, rowBytes: row,
                              bounds: rect, format: .RGBA16, colorSpace: space)
        }
        return ["ok": true, "b64": pixels.base64EncodedString()]
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String,
              let id = body["id"] as? String else { return }

        switch action {
        case "credential":
            guard message.frameInfo.isMainFrame, message.webView?.url?.isFileURL == true,
                  let payload = body["data"] as? [String: Any],
                  let op = payload["action"] as? String else { return }
            let value = payload["value"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                self.reply(id: id, dict: Self.credential(op, value))
            }
        case "rawOpen", "rawRows", "rawClose":
            guard message.frameInfo.isMainFrame, message.webView?.url?.isFileURL == true else { return }
            let payload = body["data"] as? [String: Any] ?? [:]
            rawQueue.async {
                self.reply(id: id, dict: self.rawRequest(action, payload))
            }
        case "decode":
            let payload = body["data"] as? [String: Any] ?? [:]
            let b64 = payload["b64"] as? String ?? ""
            let fullSize = payload["fullSize"] as? Bool ?? false
            DispatchQueue.global(qos: .userInitiated).async {
                self.reply(id: id, dict: Self.handleDecode(b64: b64, fullSize: fullSize))
            }
        case "save":
            let payload = body["data"] as? [String: Any] ?? [:]
            let b64 = payload["b64"] as? String ?? ""
            let mime = payload["mime"] as? String ?? "image/jpeg"
            DispatchQueue.global(qos: .userInitiated).async {
                let ok = Self.saveToPhotos(b64: b64, mime: mime)
                self.reply(id: id, dict: ["ok": ok])
            }
        case "face":
            let payload = body["data"] as? [String: Any] ?? [:]
            let b64 = payload["b64"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                self.reply(id: id, dict: Self.handleFace(b64: b64))
            }
        default:
            break
        }
    }

    static func credential(_ op: String, _ value: String) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Yingye",
                                    kSecAttrAccount as String: "api"]
        switch op {
        case "read":
            query[kSecReturnData as String] = true
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            if status == errSecItemNotFound { return ["ok": true] }
            guard status == errSecSuccess, let data = item as? Data,
                  let text = String(data: data, encoding: .utf8) else { return ["ok": false] }
            return ["ok": true, "value": text]
        case "write":
            let attrs: [String: Any] = [kSecValueData as String: Data(value.utf8),
                                        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            var status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
            if status == errSecItemNotFound {
                query.merge(attrs) { _, new in new }
                status = SecItemAdd(query as CFDictionary, nil)
            }
            return ["ok": status == errSecSuccess]
        case "delete":
            let status = SecItemDelete(query as CFDictionary)
            return ["ok": status == errSecSuccess || status == errSecItemNotFound]
        default: return ["ok": false]
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.isFileURL == true && url?.lastPathComponent == "index.html" ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        applyInsets()
    }

    /// 把安全区高度注入 CSS 变量
    func applyInsets() {
        guard let wv = webView else { return }
        let top = wv.safeAreaInsets.top
        let bottom = wv.safeAreaInsets.bottom
        let js = "document.documentElement.style.setProperty('--sai-top','\(max(0, top))px');" +
                 "document.documentElement.style.setProperty('--sai-bottom','\(max(0, bottom))px');"
        wv.evaluateJavaScript(js)
    }

    private func reply(id: String, dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.__nativeResult && window.__nativeResult('\(id)', \(json));"
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript(js)
        }
    }

    /// 存到系统相册
    static func saveToPhotos(b64: String, mime: String) -> Bool {
        let raw = b64.contains(",") ? String(b64.split(separator: ",").last ?? "") : b64
        guard let data = Data(base64Encoded: raw, options: .ignoreUnknownCharacters),
              !data.isEmpty else { return false }
        var done = false
        let sem = DispatchSemaphore(value: 0)
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                sem.signal(); return
            }
            PHPhotoLibrary.shared().performChanges({
                let options = PHAssetResourceCreationOptions()
                options.uniformTypeIdentifier = mime == "image/png" ? UTType.png.identifier : UTType.jpeg.identifier
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: options)
            }) { ok, _ in
                done = ok
                sem.signal()
            }
        }
        _ = sem.wait(timeout: .now() + 20)
        return done
    }

    static func handleDecode(b64: String, fullSize: Bool) -> [String: Any] {
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
            return ["ok": false, "error": "数据无效"]
        }
        var image: UIImage?
        if let src = CGImageSourceCreateWithData(data as CFData, nil),
           let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
            var orientation: UIImage.Orientation = .up
            if let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
               let raw = props[kCGImagePropertyOrientation] as? UInt32,
               let o = CGImagePropertyOrientation(rawValue: raw) {
                switch o {
                case .up: orientation = .up
                case .down: orientation = .down
                case .left: orientation = .left
                case .right: orientation = .right
                case .upMirrored: orientation = .upMirrored
                case .downMirrored: orientation = .downMirrored
                case .leftMirrored: orientation = .leftMirrored
                case .rightMirrored: orientation = .rightMirrored
                }
            }
            image = UIImage(cgImage: cg, scale: 1, orientation: orientation)
        }
        if image == nil { image = UIImage(data: data) }
        guard let img0 = image else { return ["ok": false, "error": "无法解码这个格式"] }
        let fixed = normalize(img0)
        let img = fullSize ? fixed : downscale(fixed, maxSide: 2400)
        guard let jpeg = img.jpegData(compressionQuality: 0.92) else {
            return ["ok": false, "error": "编码失败"]
        }
        return ["ok": true, "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()]
    }

    static func handleFace(b64: String) -> [String: Any] {
        let raw = b64.contains(",") ? String(b64.split(separator: ",").last ?? "") : b64
        guard let data = Data(base64Encoded: raw, options: .ignoreUnknownCharacters),
              let img = UIImage(data: data),
              let cg = img.cgImage else { return ["ok": false] }

        let request = VNDetectFaceLandmarksRequest()
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        do { try handler.perform([request]) } catch { return ["ok": false] }
        guard let faces = request.results, !faces.isEmpty else { return ["ok": false] }

        let face = faces.max(by: { $0.boundingBox.width * $0.boundingBox.height <
                                   $1.boundingBox.width * $1.boundingBox.height })!
        let bb = face.boundingBox
        let box: [String: Double] = [
            "x": Double(bb.minX),
            "y": Double(1 - bb.maxY),
            "w": Double(bb.width),
            "h": Double(bb.height),
        ]

        func eyeCenter(_ region: VNFaceLandmarkRegion2D?) -> [Double]? {
            guard let r = region, r.pointCount > 0 else { return nil }
            var sx = 0.0, sy = 0.0
            for i in 0..<r.pointCount {
                let p = r.normalizedPoints[i]
                sx += Double(p.x) * Double(bb.width) + Double(bb.minX)
                sy += Double(p.y) * Double(bb.height) + Double(bb.minY)
            }
            return [sx / Double(r.pointCount), 1 - sy / Double(r.pointCount)]
        }

        var dict: [String: Any] = ["ok": true, "box": box]
        if let l = eyeCenter(face.landmarks?.leftEye), let r = eyeCenter(face.landmarks?.rightEye) {
            dict["eyes"] = [l, r]
        }
        return dict
    }

    static func normalize(_ image: UIImage) -> UIImage {
        if image.imageOrientation == .up { return image }
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: image.size))
        }
    }

    static func downscale(_ image: UIImage, maxSide: CGFloat) -> UIImage {
        let w = image.size.width, h = image.size.height
        let m = max(w, h)
        if m <= maxSide { return image }
        let scale = maxSide / m
        let size = CGSize(width: w * scale, height: h * scale)
        let f = UIGraphicsImageRendererFormat.default()
        f.scale = 1
        return UIGraphicsImageRenderer(size: size, format: f).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}

struct ContentView: View {
    @State private var bridge = Bridge()

    var body: some View {
        WebContainer(bridge: bridge)
            .background(Color.black)
            .ignoresSafeArea(.all)
    }
}

struct WebContainer: UIViewRepresentable {
    let bridge: Bridge

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.userContentController.add(bridge, name: "yingye")

        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.isOpaque = false
        wv.backgroundColor = .black
        wv.scrollView.backgroundColor = .black
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.navigationDelegate = bridge
        bridge.webView = wv

        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            wv.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            bridge.applyInsets()
        }
    }
}
