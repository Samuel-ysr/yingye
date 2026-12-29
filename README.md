# 影野 · 风景调色

![Windows](https://github.com/Samuel-ysr/yingye/actions/workflows/build-windows.yml/badge.svg)
![macOS](https://github.com/Samuel-ysr/yingye/actions/workflows/build-macos.yml/badge.svg)
![Android](https://github.com/Samuel-ysr/yingye/actions/workflows/build-android.yml/badge.svg)
![iOS](https://github.com/Samuel-ysr/yingye/actions/workflows/build-ios.yml/badge.svg)
![License](https://img.shields.io/github/license/Samuel-ysr/yingye)
![Release](https://img.shields.io/github/v/release/Samuel-ysr/yingye)

**影野是一款可以用中文指令调色的风景照片编辑器。** Windows、macOS、Android 和 iPhone 均可在本机处理照片。无需配置 AI 即可使用调色、蒙版、参考图匹配和批量导出。

[下载最新版本](https://github.com/Samuel-ysr/yingye/releases/latest) · [第一次调色](#第一次调色) · [接入 AI](#接入-ai) · [从源码运行](#从源码运行) · [构建进度](https://github.com/Samuel-ysr/yingye/actions)

## v1.2.0 更新

- **调色助手**根据原图统计推荐参数，支持连续指令、强度调节、A/B 方案切换和本机风格收藏。
- **画质**新增彩噪抑制、边缘锐化、暗角补偿和胶片褪色。
- **工作台**支持参考图匹配、直方图、智能蒙版、草稿恢复和批量处理。
- **隐私**可离线使用。联网文字只发指令及调色上下文，看图模式每次发送前都会请求确认。

## 下载

到 [Releases](https://github.com/Samuel-ysr/yingye/releases) 页面按平台下载：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| **Windows 10/11（64 位）** | `yingye-win64.zip` | 解压后双击 `Yingye.exe`，绿色版免安装 |
| **macOS（Apple 芯片 arm64）** | `yingye-macos-arm64.zip` | 解压得到 `Yingye.app`，拖进「应用程序」 |
| **Android（8.0+）** | `yingye-android.apk` | 直接安装；已内置 LibRaw，支持 RAW |
| **iPhone（iOS 16+）** | `yingye-ios-unsigned.ipa` | 未签名，需自签后安装（见下方说明） |
| Mac（Intel 芯片） | 暂无预编译包 | 用源码自行构建，或等后续支持 |

Windows 请先解压整个文件夹，保留与程序同目录的 `_internal` 文件夹。iOS 包需自行签名，也可以用 Xcode 构建。Android 构建目前使用临时签名，不同版本可能无法覆盖安装。更换安装包前请导出作品并保留原图，卸载会清除应用内草稿和设置。

## 第一次调色

1. 点击「选图」。电脑端在左侧找到「AI 修图」，手机端点底部「✦ AI 修图」。
2. 点「推荐」查看场景建议，或输入「天空调蓝，地面压暗」后点「离线调整」。可继续输入「再亮一点」微调上次的区域。
3. 拖动「本次强度」查看效果。调到 0% 可回到这次调整前。想保留两个版本，可以在「方案对比与风格收藏」里存为 A 和 B。
4. 在「工作台」中选参考图或批量处理。确认效果后导出，保留原图供以后恢复草稿。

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
- 桌面蒙版可独立调整参数与曲线。手机端支持局部曝光、对比、高光、阴影、色温、色调和饱和度
- 选中蒙版时在画面上叠一层红色范围提示，1.2 秒后自动隐藏
- 画笔支持笔刷粗细、橡皮擦、清空；笔迹按画时粗细记录，改滑杆不影响已画部分
- 手机版可拖动面板顶部横条调整面板高度

### 导入 / 导出

| 项 | 支持 |
| --- | --- |
| 导入 | JPG / PNG / WebP / BMP / TIFF / HEIC / RAW（CR2、CR3、NEF、ARW、DNG、RAF、ORF、RW2…） |
| 桌面导出 | PNG 8 位或 16 位 / TIFF 16 位 / WebP 无损 / WebP 有损 / JPEG 可调质量 |
| 元数据 | 桌面 JPEG 尝试保留拍摄时间、机型、曝光信息和 ICC，GPS 需手动勾选 |

> Android 的 RAW 由内置 **LibRaw** 解码；iPhone 预览使用系统解码，RAW 导出走 Core Image；桌面端用 rawpy。
> 手机独立版可导出 JPEG、PNG 8 位和 PNG 16 位，不复制原图 EXIF。RAW 尺寸和有效精度取决于设备解码器。保存后显示解码尺寸和工作位深。

### 画质与性能

- 桌面端保留 rawpy 输出的 16 位 RGB 和 OpenCV 支持的 16 位整数图像，用浮点数调色。需要继续后期处理时可选 TIFF 16 位或 PNG 16 位。JPEG 和普通 PNG 仍为 8 位。
- Android 使用 LibRaw 输出 RGB16，iPhone 使用 Core Image 渲染 RGBA16。手机与独立网页也可分行读取非隔行 RGB/RGBA 16 位 PNG。带 ICC 或 EXIF 的 PNG 交给浏览器解码，画布通道为 8 位。PNG 16 位需要浏览器支持 CompressionStream，直接读取 16 位 PNG 还需 DecompressionStream。8 位输入导出到 16 位不能找回源文件已丢失的信息。
- 桌面大图分条处理并保留相邻行。人脸修饰需要全图坐标。手机导出分条处理并显示进度，JPEG 和普通 PNG 仍需整幅输出画布。解码原图、生成蒙版和向系统相册传输大文件仍可能占用较多内存。
- 桌面「OpenCL 噪声分析」默认关闭，可在导出设置中开启，首次编译可能较慢。不支持时回退 CPU。手机和独立网页在仅调整曝光、白平衡、饱和度和自然饱和度时尝试 WebGL2 预览。复杂效果和最终输出使用 CPU。不同平台的降噪、局部蒙版和部分风格仍有差异。
- 运行 python tests/check_precision.py 检查 16 位渐变、分块接缝、跨端颜色和 PNG 编码（需要桌面 Python 依赖及 Node.js 18+）。

### 其它

- 撤销 / 重做、缩放平移、对比原图（手机支持长按看原图）
- 拖动滑杆时停手约 0.2 秒自动刷新预览
- 启动画面、深色界面、移动端安全区适配

---

## 接入 AI

| 模式 | 使用方法 | 发送给服务商的内容 |
| --- | --- | --- |
| 词表理解 | 默认模式，点「离线调整」 | 无 |
| 联网文字 | 配置 API 后点「联网文字」 | 指令、照片统计、调色参数和最近对话 |
| 联网看图 | 选择支持视觉输入的模型，点「联网看图」并确认 | 文字上下文及最长边 512 像素的 JPEG 预览 |

打开「AI 修图」中的 ⚙ 设置，选择「接入 API」。填写接口地址、模型名和自己的 API Key。使用 DeepSeek 时可点 Flash 或 Pro 快选，模型名以服务商账户可用列表为准。点「测试连接」，成功后在电脑点「保存」，在手机点「完成」。

测试只检查短文本请求。若文字成功但看图失败，请检查模型是否支持图片输入。独立网页还需接口允许浏览器跨域访问。请勿把密钥写入仓库或公开截图。

### 调整方式和隐私

导入照片后，打开「AI 修图」。本地分析亮度、色彩、暗部和高光占比，以及横向细节分布。提示来自像素统计，无法识别具体人物或物体。

- 点击自然、通透、暖光、电影，可从同一起点切换四个本地方案。拖动本次强度，0% 恢复本轮前的效果。
- 离线调整支持常用说法，例如「天空调蓝，地面压暗」「再暗一点」。中心选区是椭圆，下半部使用渐变，天空由本地算法估算。多轮调整保留已有参数和蒙版。
- 在 ⚙ 中接入兼容 Chat Completions 的模型。联网文字发送本轮指令、原图统计、调色参数和同一接口与模型最近四轮对话，不附图。
- 联网看图要求模型支持图片，每次确认后额外发送原图缩略图（长边最多 512 像素，重新编码的 JPEG）。缩略图仍可能包含人脸或文字。不会发送原文件或复制原图 EXIF。API 调用可能计费。
- 清对话保留已应用效果。换图、撤销或重做清空会话。会话仅在内存中保留。

Windows 使用凭据管理器，macOS 和 iOS 使用钥匙串，Android 使用 Keystore 保护本地密钥。独立网页新密钥仅在当前页面有效。旧版设置请打开 AI 设置保存一次，验证成功后移除原配置中的明文密钥。环境变量和 key.txt 由用户自行管理，仅用于默认 DeepSeek 地址。

连接测试会向所选服务发送密钥和短文本，可能产生少量费用。切换服务地址需重填密钥。支持 Flash、Pro 快选和自定义模型。Python 服务默认只监听本机。

---

## 编辑技巧

### 场景推荐与方案对比

在 AI 助手里点「推荐」，可根据原图亮度、对比和颜色统计得到本地调色建议。指令按增减量处理，例如「曝光加0.2，色温减8」或「天空压暗」后接「再降低高光10」。调整强度可查看实际变化量。

展开「方案对比与风格收藏」，先存 A，再修改并存 B。点「看 A」或「看 B」会将所选方案应用到当前编辑，换图后清空。手机端沿用当前 LUT。记住风格会覆盖设备上唯一一套收藏，只保存助手支持的全局滑杆值，不含图像、局部蒙版、曲线、LUT、对话和密钥。可在下一张照片套用或删除。网页收藏依赖浏览器本地存储。

运行 `python tests/check_plans.py` 可通过 Edge 和模拟接口检查方案切换、收藏和看图确认。

### 细节与胶片

电脑端在「效果」、手机端在「细节」里调整。彩噪抑制主要平滑色彩波动，边缘锐化增强亮度轮廓。暗角补偿按离画面中心的距离提亮边角，适合手动校正镜头失光。胶片褪色可抬升黑位、压低白点。四项默认关闭。

预设新增暖阳负片、冷杉反转片和银盐灰阶。它们是创意配色，不依赖外部胶片文件。选中手机蒙版后，曝光、对比、高光、阴影、色温、色调与饱和度仅作用于选区，标有「全局」的滑杆仍处理整张照片。

### 调色工作台

打开照片后可查看 RGB 直方图和接近纯黑、纯白的像素占比。选一张参考图即可在本机匹配色调，用强度滑杆控制效果。天空、植被、阴影和高光蒙版按颜色和亮度估算，应用前请检查范围。

草稿保存在当前设备的应用目录或浏览器存储中。重新打开同一原图即可恢复编辑参数。请保留原图，清除应用数据或浏览器存储可能丢失草稿。草稿不会跨设备同步。

批量处理默认不套用局部蒙版。桌面和浏览器可下载 ZIP，手机应用通过系统相册保存。建议先用少量照片确认效果。

安装项目依赖、Playwright 和 Edge 后，可从仓库根目录运行 `python tests/check_studio.py` 验证三种布局。

## 从源码运行

```bash
pip install -r requirements.txt
python app.py        # 浏览器打开 http://127.0.0.1:8901
python desktop.py    # 原生窗口
```

修改 studio.js、coach.js、手机端 app.js、engine.js、export.js 或 gpu.js 后，在仓库根目录运行 `python build_mobile.py` 更新两端共用的 bundle.js。可用 `node tests/check_mobile.cjs` 和 `python tests/check_metadata.py` 检查导出逻辑（需要 Node.js 18+ 和 Pillow）。

手机版是独立的网页应用（`ios/Yingye/www`），用普通静态服务器即可预览：

```bash
cd ios/Yingye/www && python -m http.server 8910
```

### 自行打包

Windows（文件夹版，启动更快）：

```bat
pyinstaller --noconfirm --onedir --windowed --name "Yingye" --icon icon/icon.ico ^
  --add-data "luts;luts" --add-data "models;models" --add-data "coach.js;." --add-data "studio.js;." ^
  --collect-all pillow_heif --collect-all rawpy ^
  --hidden-import webview.platforms.edgechromium ^
  --hidden-import webview.platforms.winforms desktop.py
```

macOS：

```bash
pip install pyobjc-core pyobjc-framework-Cocoa pyobjc-framework-WebKit
pyinstaller --noconfirm --windowed --name "Yingye" --icon icon/icon.ico \
  --add-data "luts:luts" --add-data "models:models" --add-data "coach.js:." --add-data "studio.js:." \
  --collect-all pillow_heif --collect-all rawpy \
  --hidden-import webview.platforms.cocoa desktop.py
```

Android（需要 Android SDK + NDK）：

```bash
python build_mobile.py
mkdir -p android/app/src/main/assets/www
cp ios/Yingye/www/index.html ios/Yingye/www/bundle.js android/app/src/main/assets/www/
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

### 回归测试

从仓库根目录运行。浏览器测试需要 Edge 和 Python 的 playwright 包，联网流程使用模拟响应。

```bash
python -m pip install playwright
node tests/check_mobile.cjs
node tests/check_ai_mobile.cjs
node tests/check_coach.cjs
python tests/check_ai.py
python tests/check_coach.py
python tests/check_metadata.py
python tests/check_precision.py
python tests/check_studio.py
python tests/check_plans.py
```

### 自动发版

推送新的 `v*` 标签会触发四个 GitHub Actions 工作流。各平台完成后分别上传至同一个 Release。若缺少某个平台的文件，请查看对应工作流的运行状态。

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
studio.js         多端共用的调色工作台、草稿与批量处理
coach.js          桌面、手机共用的照片分析和调色对话
faces.py          人像处理（YuNet 关键点，桌面端）
models/           YuNet 人脸检测模型
ios/Yingye/www/   手机端网页应用（iOS/Android 共用）
  engine.js       浮点调色与分块渲染
  export.js       分块导出与 16 位 PNG 编解码
  gpu.js          WebGL2 快速预览
  app.js          界面逻辑
  bundle.js       打包后的单文件脚本
android/          Android WebView 壳 + LibRaw（JNI）
ios/Yingye/       iOS WKWebView 壳
```

## 已知限制

- **手机端不依赖电脑**：调色在手机本地完成；只有 AI 联网时才需要网络
- **iPhone 安装前需要签名**
- **macOS 预编译包仅支持 Apple 芯片**
- **Android 的 RAW 解码**速度取决于照片大小和设备性能
- 独立网页版没有原生 RAW 解码桥。需要处理相机原始文件时优先使用桌面版或手机安装包。
- 手机端暂不支持 LUT 导入、人像修图（桌面端保留）

## 许可

[MIT](LICENSE) © Samuel-ysr
