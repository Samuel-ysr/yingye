"""一键出 IPA：提交 → 推送 → 触发构建 → 等完成 → 下载（纯 urllib，不依赖 gh）"""

import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

ROOT = r"D:\dsh\landscape"
GIT = r"C:\Program Files\Git\cmd\git.exe"
REPO = "Samuel-ysr/yingye"
TAG = "v1.1.4"
PROXY = "http://127.0.0.1:7897"
ENV = dict(os.environ, HTTPS_PROXY=PROXY, GIT_TERMINAL_PROMPT="0")


def run(cmd, check=True):
    r = subprocess.run(cmd, cwd=ROOT, env=ENV, capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        print((r.stdout or "") + (r.stderr or ""))
        raise SystemExit(f"失败: {cmd}")
    return r


def token():
    r = subprocess.run([GIT, "credential", "fill"], cwd=ROOT, env=ENV,
                       input="protocol=https\nhost=github.com\n\n",
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    for line in r.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("拿不到 GitHub token")


def http(url, tok, method="GET", body=None, retries=5):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({
        "https": PROXY, "http": PROXY,
    }))
    data = json.dumps(body).encode() if body is not None else None
    last = None
    for _ in range(retries):
        try:
            req = urllib.request.Request(url, data=data, method=method)
            req.add_header("Authorization", f"token {tok}")
            req.add_header("Accept", "application/vnd.github+json")
            if data:
                req.add_header("Content-Type", "application/json")
            with opener.open(req, timeout=60) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(4)
    raise SystemExit(f"GitHub API 失败: {last}")


def main():
    msg = sys.argv[1] if len(sys.argv) > 1 else "chore(ios): 更新"

    if run([GIT, "status", "--porcelain"]).stdout.strip():
        run([GIT, "add", "-A"])
        run([GIT, "-c", "user.name=Samuel-ysr",
             "-c", "user.email=306718557+Samuel-ysr@users.noreply.github.com",
             "commit", "-q", "-m", msg])
        print("提交:", run([GIT, "log", "-1", "--format=%h %s"]).stdout.strip())
    else:
        print("没有新改动")

    tok = token()
    basic = base64.b64encode(f"x-access-token:{tok}".encode()).decode()
    for _ in range(6):
        r = run([GIT, "-c", f"http.extraHeader=Authorization: Basic {basic}",
                 "push", "origin", "main"], check=False)
        if r.returncode == 0:
            break
        time.sleep(5)
    print("已推送 main")

    http(f"https://api.github.com/repos/{REPO}/actions/workflows/build-ios.yml/dispatches",
         tok, method="POST", body={"ref": "main", "inputs": {"tag": TAG}})
    print("已触发构建")

    for _ in range(80):
        time.sleep(15)
        runs = http(f"https://api.github.com/repos/{REPO}/actions/runs?per_page=5", tok)["workflow_runs"]
        ios = [x for x in runs if x["name"] == "build-ios"]
        if not ios:
            continue
        cur = ios[0]
        if cur["status"] == "completed":
            print("构建结果:", cur["conclusion"])
            if cur["conclusion"] != "success":
                raise SystemExit("构建失败")
            break
        print(" …", cur["status"])

    dst = os.path.join(ROOT, "dist", "yingye-ios-unsigned.ipa")
    url = f"https://github.com/{REPO}/releases/download/{TAG}/yingye-ios-unsigned.ipa"
    no_proxy = {k: v for k, v in ENV.items() if "PROXY" not in k.upper()}
    for _ in range(8):
        if os.path.exists(dst):
            os.remove(dst)
        subprocess.run(["curl.exe", "-s", "-L", "--max-time", "180", "--retry", "2",
                        "-o", dst, url], cwd=ROOT, env=no_proxy)
        if os.path.exists(dst) and os.path.getsize(dst) > 150000:
            break
        time.sleep(4)

    print(f"IPA: {dst} ({os.path.getsize(dst)//1024} KB)")


if __name__ == "__main__":
    main()
