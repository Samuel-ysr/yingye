import SwiftUI
import WebKit
import Vision
import ImageIO
import UniformTypeIdentifiers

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

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String,
              let id = body["id"] as? String else { return }

        switch action {
        case "decode":
            let payload = body["data"] as? [String: Any] ?? [:]
            let b64 = payload["b64"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                self.reply(id: id, dict: Self.handleDecode(b64: b64))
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

    static func handleDecode(b64: String) -> [String: Any] {
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
            return ["ok": false, "error": "数据无效"]
        }
        var image: UIImage?
        if let src = CGImageSourceCreateWithData(data as CFData, nil),
           let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
            image = UIImage(cgImage: cg)
        }
        if image == nil { image = UIImage(data: data) }
        guard let img0 = image else { return ["ok": false, "error": "无法解码这个格式"] }
        let img = downscale(img0, maxSide: 2400)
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
