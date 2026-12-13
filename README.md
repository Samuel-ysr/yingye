# 影野 · 风景调色

![Windows](https://github.com/Samuel-ysr/yingye/actions/workflows/build-windows.yml/badge.svg)
![macOS](https://github.com/Samuel-ysr/yingye/actions/workflows/build-macos.yml/badge.svg)
![Android](https://github.com/Samuel-ysr/yingye/actions/workflows/build-android.yml/badge.svg)
![iOS](https://github.com/Samuel-ysr/yingye/actions/workflows/build-ios.yml/badge.svg)
![License](https://img.shields.io/github/license/Samuel-ysr/yingye)
![Release](https://img.shields.io/github/v/release/Samuel-ysr/yingye)

Lightroom 风格的风景照片调色工具，**桌面 + 手机四端**：
Windows、macOS（Apple 芯片）、Android、iPhone。

界面仿 Lightroom：桌面版三栏布局，手机版底部工具条 + 上拉参数面板。
一句话描述需求就能调色，也能手动精调蒙版、曲线、分级。

> 照片默认在**本机处理**，不上传。AI 功能可离线走词表，也可以填自己的 API Key 接大模型。

---

## 下载

到 [Releases](https://github.com/Samuel-ysr/yingye/releases) 页面按平台下载：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| **Windows 10/11（64 位）** | `yingye-win64.zip` | 解压后双击 `影野.exe`，绿色版免安装 |
| **macOS（Apple 芯片 M1–M4）** | `yingye-macos-arm64.zip` | 解压得到 `Yingye.app`，拖进「应用程序」 |
| **Android（8.0+）** | `yingye-android.apk` | 直接安装；已内置 LibRaw，支持 RAW |
| **iPhone** | `yingye-ios-unsigned.ipa` | 未签名，需自签后安装（见下方说明） |
| Mac（Intel 芯片） | 暂无预编译包 | 用源码自行构建，或等后续支持 |

### 首次打开的系统提示

**macOS**：提示「无法验证开发者」。
右键 App → 打开 → 再点「打开」，或终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/Yingye.app
```

**iPhone**：IPA 是未签名的，苹果不允许直接安装，需要先签名（免费 Apple ID 即可）：

1. 电脑装 [Sideloadly](https://sideloadly.io/) 或爱思助手的「IPA 签名」
2. 手机连电脑，把 `yingye-ios-unsigned.ipa` 拖进去
3. 输入自己的 Apple ID 签名后安装
4. 首次运行到「设置 → 通用 → VPN 与设备管理」信任证书

> 免费账号签名的 App **7 天过期**，到期重新签一次即可。

**Android**：允许「安装未知来源应用」后直接装。APK 使用自签名证书，和上架商店无关。

---

## 功能

### 调色

- **一句话 AI 调色**：输入「整体通透一点」「天空调蓝、地面压暗」，自动判断全局调整还是建蒙版分区处理
- **参数**：曝光（线性光）、对比、高光、阴影、白色、黑色、色温、色调、自然饱和、饱和、清晰度、去雾、降噪、暗角、颗粒、锐化
- **HSL 分色**：8 个色相 × 色相 / 饱和 / 明度，滑杆带彩色渐变轨道
- **曲线**：RGB 复合 + R/G/B 单通道，单调三次插值，浮层拖点实时预览
- **颜色分级**：阴影 / 中间调 / 高光三区域色轮 + 饱和
- **3D LUT**：内置风格 LUT，也支持导入自己的 `.cube`
- **预设**：日系 / 黄昏 / 电影感 / 胶片 / 天空更蓝 / 去灰 / 黑白 等

### 蒙版

- 类型：**整张图片 / 线性渐变 / 径向 / 天空 / 亮度范围 / 画笔**
- 每个蒙版有独立参数与曲线，可重命名、删除
- 选中蒙版时在画面上叠一层红色范围提示，1.2 秒后自动隐藏
- 画笔支持笔刷粗细、橡皮擦、清空；笔迹按画时粗细记录，改滑杆不影响已画部分
- 手机版可拖动面板顶部横条调整面板高度

### 导入 / 导出

| 项 | 支持 |
| --- | --- |
| 导入 | JPG / PNG / WebP / BMP / TIFF / HEIC / RAW（CR2、CR3、NEF、ARW、DNG、RAF、ORF、RW2…） |
| 导出 | PNG 无损 / TIFF 16 位 / WebP 无损 / WebP 有损 / JPEG 可调质量 |
| 元数据 | 导出 JPEG 时保留原图的 **EXIF / GPS / ICC**（拍摄时间、机型、位置） |

> Android 的 RAW 由内置 **LibRaw** 解码；iPhone 走系统 ImageIO；桌面端用 rawpy。
> PNG / TIFF 本身不支持 EXIF，要保留拍摄信息请导出 JPEG。

### 其它

- 撤销 / 重做、缩放平移、对比原图（手机支持长按看原图）
- 拖动滑杆时停手约 0.2 秒自动刷新预览
- 启动画面、深色界面、移动端安全区适配

---

## AI 说明

两种模式，在「AI 修图」右侧的 ⚙ 里切换：

| 模式 | 特点 |
| --- | --- |
| **词表理解**（默认） | 完全离线，不需要 Key。认识约 150 个词条：区域（天空/下半/主体）、风格（日系/电影感/赛博朋克…）、操作（提亮/压暗/去灰）、强度（稍微/很）、否定（不要太黄） |
| **接入 API** | 填接口地址 + 模型名 + Key，能理解自由描述。默认模型 `deepseek-flash`，兼容任何 OpenAI 格式接口（包括本地 Ollama） |

接入 API 后，模型可以返回两类结果：

```json
{
  "params": { "exposure": 0.15, "dehaze": 12 },
  "masks": [
    { "type": "sky",    "params": { "temp": 18, "saturation": 10 } },
    { "type": "linear", "geo": { "angle": 0, "y": 0.75 },
                        "params": { "exposure": -0.25 } }
  ],
  "reason": "天空偏灰、地面太亮"
}
```

也就是**一句话就能让它自动建蒙版**并分区调色。

Key 只存在本机（桌面版存 `ai_settings.json`，手机端存本地存储），不会上传。

---

## 从源码运行

```bash
pip install -r requirements.txt
python app.py        # 浏览器打开 http://127.0.0.1:8901
python desktop.py    # 原生窗口
```

手机版是独立的网页应用（`ios/Yingye/www`），用普通静态服务器即可预览：

```bash
cd ios/Yingye/www && python -m http.server 8910
```

### 自行打包

Windows（文件夹版，启动更快）：

```bat
pyinstaller --noconfirm --onedir --windowed --name "Yingye" --icon icon/icon.ico ^
  --add-data "luts;luts" --add-data "models;models" ^
  --collect-all pillow_heif --collect-all rawpy ^
  --hidden-import webview.platforms.edgechromium ^
  --hidden-import webview.platforms.winforms desktop.py
```

macOS：

```bash
pip install pyobjc-core pyobjc-framework-Cocoa pyobjc-framework-WebKit
pyinstaller --noconfirm --windowed --name "Yingye" --icon icon/icon.ico \
  --add-data "luts:luts" --add-data "models:models" \
  --collect-all pillow_heif --collect-all rawpy \
  --hidden-import webview.platforms.cocoa desktop.py
```

Android（需要 Android SDK + NDK）：

```bash
cd android && gradle assembleRelease
# 产物：app/build/outputs/apk/release/*.apk
```

iOS（需要 macOS + Xcode）：

```bash
brew install xcodegen
cd ios && xcodegen generate
xcodebuild -project Yingye.xcodeproj -scheme Yingye -sdk iphoneos \
  -configuration Release CODE_SIGNING_ALLOWED=NO build
```

### 自动发版

推 tag 会同时触发四个平台的构建，并把安装包挂到 Release：

```bash
git tag v1.1.5 && git push origin v1.1.5
```

---

## 项目结构

```
app.py            桌面版服务端 + 内嵌网页界面
desktop.py        pywebview 原生窗口
grading.py        调色管线（曝光/对比/HSL/分级/分离色调/人像）
curves.py         单调三次曲线
masks.py          蒙版生成（线性/径向/天空/亮度）
luts.py           .cube 解析与应用
nl.py             离线词表解析
ai.py             大模型调用（可选）
faces.py          人像处理（YuNet 关键点，桌面端）
models/           YuNet 人脸检测模型
ios/Yingye/www/   手机端网页应用（iOS/Android 共用）
  engine.js       本地渲染引擎（纯 JS）
  app.js          界面逻辑
  bundle.js       打包后的单文件脚本
android/          Android WebView 壳 + LibRaw（JNI）
ios/Yingye/       iOS WKWebView 壳
```

## 已知限制

- **手机端不依赖电脑**：调色在手机本地完成；只有 AI 联网时才需要网络
- **iPhone 必须自签**：没有苹果开发者账号，无法免签安装
- **macOS 只有 Apple 芯片版**：GitHub 的 Intel Mac 运行器排不上队
- **Android 的 RAW 解码**比桌面慢（CR3 大约 1–3 秒）
- 内部管线为 8 位；RAW 解码后降到 8 位处理
- 手机端暂不支持 LUT 导入、人像修图（桌面端保留）

## 许可

[MIT](LICENSE) © Samuel-ysr
