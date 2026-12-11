"""一键出 IPA：提交 → 推送 → 触发构建 → 等完成 → 下载。仅用于手机端改动。"""

import json
import os
import subprocess
import sys
import time
import urllib.request

ROOT = r"D:\dsh\landscape"
GIT = r"C:\Program Files\Git\cmd\git.exe"
GH = r"D:\dsh\tools\gh\bin\gh.exe"
REPO = "Samuel-ysr/yingye"
TAG = "v1.1.4"
ENV = dict(os.environ, HTTPS_PROXY="http://127.0.0.1:7897", GIT_TERMINAL_PROMPT="0")


def run(cmd, check=True, capture=True):
    r = subprocess.run(cmd, cwd=ROOT, env=ENV, shell=isinstance(cmd, str),
                       capture_output=capture, text=True, encoding="utf-8", errors="replace")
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


def main():
    msg = sys.argv[1] if len(sys.argv) > 1 else "chore(ios): 更新"

    status = run([GIT, "status", "--porcelain"]).stdout.strip()
    if status:
        run([GIT, "add", "-A"])
        run([GIT, "-c", "user.name=Samuel-ysr",
             "-c", "user.email=306718557+Samuel-ysr@users.noreply.github.com",
             "commit", "-q", "-m", msg])
        print("提交:", run([GIT, "log", "-1", "--format=%h %s"]).stdout.strip())
    else:
        print("没有新改动，直接构建")

    tok = token()
    basic = __import__("base64").b64encode(f"x-access-token:{tok}".encode()).decode()

    for _ in range(6):
        r = run([GIT, "-c", f"http.extraHeader=Authorization: Basic {basic}",
                 "push", "origin", "main"], check=False)
        if r.returncode == 0:
            break
        time.sleep(5)
    print("已推送 main")

    env2 = dict(ENV, GH_TOKEN=tok)
    for _ in range(5):
        r = subprocess.run([GH, "workflow", "run", "build-ios.yml", "--repo", REPO,
                            "-f", f"tag={TAG}"], cwd=ROOT, env=env2,
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 0:
            break
        time.sleep(6)
    print("已触发构建")

    def api(path):
        r = subprocess.run([GH, "api", path], cwd=ROOT, env=env2,
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        return json.loads(r.stdout)

    time.sleep(20)
    run_id = None
    for _ in range(60):
        runs = api(f"repos/{REPO}/actions/runs?per_page=5")["workflow_runs"]
        ios = [x for x in runs if x["name"] == "build-ios"]
        if ios:
            cur = ios[0]
            if cur["status"] == "completed":
                print("构建结果:", cur["conclusion"])
                if cur["conclusion"] != "success":
                    raise SystemExit("构建失败")
                run_id = cur["id"]
                break
            print(" …", cur["status"])
        time.sleep(15)

    dst = os.path.join(ROOT, "dist", "yingye-ios-unsigned.ipa")
    url = f"https://github.com/{REPO}/releases/download/{TAG}/yingye-ios-unsigned.ipa"
    for _ in range(8):
        if os.path.exists(dst):
            os.remove(dst)
        env_direct = {k: v for k, v in ENV.items() if 'PROXY' not in k.upper()}
        subprocess.run(["curl.exe", "-s", "-L", "--max-time", "120", "--retry", "2",
                        "-o", dst, url], cwd=ROOT, env=env_direct)
        if os.path.exists(dst) and os.path.getsize(dst) > 150000:
            break
        time.sleep(3)

    print(f"IPA: {dst} ({os.path.getsize(dst)//1024} KB)")


if __name__ == "__main__":
    main()
