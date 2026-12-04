# 影野 · 风景调色

![Windows build](https://github.com/Samuel-ysr/yingye/actions/workflows/build-windows.yml/badge.svg)
![macOS build](https://github.com/Samuel-ysr/yingye/actions/workflows/build-macos.yml/badge.svg)
![License](https://img.shields.io/github/license/Samuel-ysr/yingye)
![Release](https://img.shields.io/github/v/release/Samuel-ysr/yingye)

一个风景照片调色工具，界面仿 Lightroom（三栏 + 右侧参数面板）。
支持 **Windows** 和 **macOS**（Apple 芯片），全部处理都在本地完成，不上传任何图片。

## 下载

到 [Releases](https://github.com/Samuel-ysr/yingye/releases) 页面，按系统选对应文件：

| 系统 | 下载文件 | 说明 |
| --- | --- | --- |
| **Windows 10/11（64 位）** | `yingye-win64.zip` | 解压后双击 `影野.exe` |
| **Mac（Apple 芯片 M1/M2/M3/M4）** | `yingye-macos-arm64.zip` | 解压得到 `Yingye.app`，拖进「应用程序」 |
| Mac（Intel 芯片） | 暂无预编译包 | 需按下方「自行打包」用源码构建 |

> **Mac 首次打开**：系统会提示「无法验证开发者」。
> 右键点 App → 打开 → 再点「打开」即可；或终端执行
> `xattr -dr com.apple.quarantine /Applications/Yingye.app`

## 功能

- **一句话 AI 调色**：左边输入「整体通透一点」「把天空调暖」，自动判断是全局调整还是建蒙版
- **蒙版系统**：整张图片 / 画笔 / 线性渐变 / 径向 / 天空 / 亮度范围，每个蒙版独立参数，可重命名，切换时闪烁选区
- **调色参数**：曝光（线性光）、对比、高光、阴影、白色、黑色、色温、色调、自然/饱和度、清晰度、去雾、降噪、暗角、颗粒、锐化、分离色调
- **HSL 分色**：8 个色相 × 色相/饱和/明度
- **曲线**：RGB 复合 + R/G/B 单通道，单调三次插值
- **3D LUT**：内置 3 个风格 + 支持自定义 `.cube`
- **预设**：日系 / 电影感 / 赛博朋克 / 哈苏 / 徕卡 / 宫崎骏 / 新海诚 等
- **导入**：JPG / PNG / WebP / BMP / TIFF / HEIC（iPhone）/ RAW（CR2、CR3、NEF、ARW、DNG…）
- **导出**：PNG 无损 / TIFF 16 位 / WebP 无损 / WebP 有损 / JPEG 可调质量
- **缩放平移 / 撤销重做**

## 从源码运行

```bash
pip install -r requirements.txt
python app.py        # 浏览器打开 http://127.0.0.1:8901
python desktop.py    # 原生窗口
```

## 自行打包

Windows（文件夹版，启动更快）：

```bat
pyinstaller --noconfirm --onedir --windowed --name "Yingye" --icon icon/icon.ico ^
  --add-data "luts;luts" --collect-all pillow_heif --collect-all rawpy ^
  --hidden-import webview.platforms.edgechromium --hidden-import webview.platforms.winforms ^
  desktop.py
```

macOS：

```bash
pip install pyobjc-core pyobjc-framework-Cocoa pyobjc-framework-WebKit
pyinstaller --noconfirm --windowed --name "Yingye" --icon icon/icon.ico \
  --add-data "luts:luts" --collect-all pillow_heif --collect-all rawpy \
  --hidden-import webview.platforms.cocoa desktop.py
```

推 tag 会触发 GitHub Actions 自动构建两个平台并发到 Release：

```bash
git tag v1.0.1 && git push origin v1.0.1
```

## 说明

- AI 区域判断默认走**离线规则**（不需要 API key）；配置 `key.txt` 后可切换大模型
- 内部管线为 8 位，RAW 解码用 16 位后降到 8 位
- 图片处理全部在本地完成

## 许可

[MIT](LICENSE)
