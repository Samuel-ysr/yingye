"""桌面版启动器：起一个本地服务，用原生窗口（或浏览器）打开界面。

打包成 exe 后双击即可使用，不需要命令行。
"""

import os
import socket
import sys
import threading
import time
import webbrowser
from http.server import ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
if BASE not in sys.path:
    sys.path.insert(0, BASE)


def _in_use(port):
    """先尝试连一下：Windows 上 SO_REUSEADDR 会让 bind 成功但端口其实被人占着"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def free_port(prefer=8900):
    for port in range(prefer, prefer + 30):
        if _in_use(port):
            continue
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", port))
                return port
        except OSError:
            continue
    return 0


def start_server(port):
    from app import Handler
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    port = free_port()
    httpd = start_server(port)
    url = f"http://127.0.0.1:{port}/"
    print(f"调色工作台已启动: {url}")

    # 优先用系统 WebView 做原生窗口；没有就退回默认浏览器
    try:
        import webview
        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.create_window("影野", url, width=1280, height=860, min_size=(960, 640))
        webview.start()
    except Exception:
        webbrowser.open(url)
        print("已用浏览器打开，关闭此窗口即可退出")
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
