import SwiftUI
import WebKit

@main
struct YingyeApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    let readAccess: URL?

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.scrollView.bounces = false
        if let access = readAccess {
            wv.loadFileURL(url, allowingReadAccessTo: access)
        } else {
            wv.load(URLRequest(url: url))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct ContentView: View {
    @AppStorage("server") private var server: String = "http://100.107.0.120:8900"
    @AppStorage("useLocal") private var useLocal: Bool = true
    @State private var reloadKey = UUID()
    @State private var showServer = false

    private var localURL: URL? {
        Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www")
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            if useLocal, let url = localURL {
                WebView(url: url, readAccess: url.deletingLastPathComponent())
                    .id(reloadKey)
                    .ignoresSafeArea(.keyboard)
            } else if let url = URL(string: normalize(server)) {
                WebView(url: url, readAccess: nil)
                    .id(reloadKey)
                    .ignoresSafeArea(.keyboard)
            } else {
                Text("地址无效").foregroundStyle(.white)
            }

            Button {
                showServer.toggle()
            } label: {
                Image(systemName: "gearshape.fill")
                    .padding(9)
                    .background(.ultraThinMaterial, in: Circle())
            }
            .padding(12)
        }
        .sheet(isPresented: $showServer) {
            NavigationStack {
                Form {
                    Section("运行方式") {
                        Toggle("本机处理（离线）", isOn: $useLocal)
                    }
                    Section("电脑模式地址（可选）") {
                        TextField("http://100.x.x.x:8900", text: $server)
                            .keyboardType(.URL)
                            .autocapitalization(.none)
                    }
                }
                .navigationTitle("影野设置")
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("完成") { reloadKey = UUID() }
                    }
                }
            }
            .presentationDetents([.medium])
        }
    }

    private func normalize(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.hasPrefix("http") ? t : "http://" + t
    }
}
