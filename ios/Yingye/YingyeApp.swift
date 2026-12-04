import SwiftUI
import WebKit
import Vision
import ImageIO
import UniformTypeIdentifiers

@main
struct YingyeApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

final class Bridge: NSObject, WKScriptMessageHandler {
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
                let result = Self.handleDecode(b64: b64)
                self.reply(id: id, dict: result)
            }
        case "face":
            let payload = body["data"] as? [String: Any] ?? [:]
            let b64 = payload["b64"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                let result = Self.handleFace(b64: b64)
                self.reply(id: id, dict: result)
            }
        default:
            break
        }
    }

    private func reply(id: String, dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              var json = String(data: data, encoding: .utf8) else { return }
        json = json.replacingOccurrences(of: "\\", with: "\\\\")
                    .replacingOccurrences(of: "'", with: "\\'")
                    .replacingOccurrences(of: "\n", with: "\\n")
        let js = "window.__nativeResult && window.__nativeResult('\(id)', \(json));"
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript(js)
        }
    }

    // MARK: - 解码（支持 HEIC / RAW）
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
        guard var img = image else { return ["ok": false, "error": "无法解码这个格式"] }

        img = downscale(img, maxSide: 2400)
        guard let jpeg = img.jpegData(compressionQuality: 0.92) else {
            return ["ok": false, "error": "编码失败"]
        }
        return ["ok": true, "dataUrl": "data:image/jpeg;base64," + jpeg.base64EncodedString()]
    }

    // MARK: - 人脸关键点（Vision）
    static func handleFace(b64: String) -> [String: Any] {
        let raw = b64.contains(",") ? String(b64.split(separator: ",").last ?? "") : b64
        guard let data = Data(base64Encoded: raw, options: .ignoreUnknownCharacters),
              let img = UIImage(data: data),
              let cg = img.cgImage else {
            return ["ok": false]
        }

        let request = VNDetectFaceLandmarksRequest()
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return ["ok": false]
        }
        guard let faces = request.results, !faces.isEmpty else { return ["ok": false] }

        let face = faces.max(by: { $0.boundingBox.width * $0.boundingBox.height <
                                   $1.boundingBox.width * $1.boundingBox.height })!
        let bb = face.boundingBox
        // Vision 原点在左下，转成左上
        let box = [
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

        let left = eyeCenter(face.landmarks?.leftEye)
        let right = eyeCenter(face.landmarks?.rightEye)
        var dict: [String: Any] = ["ok": true, "box": box]
        if let l = left, let r = right { dict["eyes"] = [l, r] }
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
            .ignoresSafeArea(.keyboard)
    }
}

struct WebContainer: UIViewRepresentable {
    let bridge: Bridge

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.userContentController.add(bridge, name: "yingye")

        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.scrollView.bounces = false
        bridge.webView = wv

        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            wv.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
