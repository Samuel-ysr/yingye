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

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.allowsBackForwardNavigationGestures = true
        wv.scrollView.bounces = false
        wv.load(URLRequest(url: url))
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct ContentView: View {
    @AppStorage("server") private var address: String = "http://100.107.0.120:8900"
    @State private var loaded: URL?
    @State private var editing: Bool = false

    var body: some View {
        VStack(spacing: 0) {
            if editing {
                HStack(spacing: 8) {
                    TextField("电脑地址，如 http://100.x.x.x:8900", text: $address)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(false)
                    Button("打开") {
                        open()
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(10)
            }

            ZStack(alignment: .topTrailing) {
                if let u = loaded {
                    WebView(url: u)
                        .ignoresSafeArea(.keyboard)
                } else {
                    VStack(spacing: 14) {
                        Text("影野")
                            .font(.largeTitle.bold())
                        Text("先在电脑上运行影野，然后填地址")
                            .foregroundStyle(.secondary)
                        if !address.isEmpty {
                            Button("连接 \(address)") { open() }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.black)
                    .foregroundStyle(.white)
                }

                Button {
                    editing.toggle()
                } label: {
                    Image(systemName: "gearshape.fill")
                        .padding(10)
                        .background(.ultraThinMaterial, in: Circle())
                }
                .padding(12)
            }
        }
        .onAppear {
            if loaded == nil { open() }
        }
    }

    private func open() {
        var s = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.hasPrefix("http") { s = "http://" + s }
        if let u = URL(string: s) {
            loaded = u
            editing = false
        }
    }
}
