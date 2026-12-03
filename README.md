# 影野 · 风景调色

一个跑在 Windows 上的风景照片调色工具，界面仿 Lightroom（三栏 + 右侧参数面板）。

![界面](icon/icon.ico)

## 功能

- **一句话 AI 调色**：左边输入「整体通透一点」「把天空调暖」，自动判断是全局调整还是建蒙版
- **蒙版系统**：整张图片 / 画笔 / 线性渐变 / 径向 / 天空 / 亮度范围，每个蒙版独立参数，可重命名、切换时闪烁选区
- **调色参数**：曝光（线性光）、对比、高光、阴影、白色、黑色、色温、色调、自然饱和度、饱和度、清晰度、去雾、降噪、暗角、颗粒、锐化、分离色调
- **HSL 分色**：8 个色相 × 色相/饱和/明度
- **曲线**：RGB 复合 + R/G/B 单通道，单调三次插值
- **3D LUT**：内置 3 个风格 + 支持自定义 `.cube`
- **预设**：日系 / 电影感 / 赛博朋克 / 哈苏 / 徕卡 / 宫崎骏 / 新海诚 等
- **导入**：JPG / PNG / WebP / BMP / TIFF / HEIC（iPhone）/ RAW（CR2、CR3、NEF、ARW、DNG…）
- **导出**：PNG 无损 / TIFF 16 位 / WebP 无损 / WebP 有损 / JPEG 可调质量
- **缩放平移**：滚轮缩放、拖动平移、适应窗口
- **撤销重做**：↶ ↷ 或 Ctrl+Z / Ctrl+Shift+Z

## 运行（源码）

```bash
pip install -r requirements.txt
python app.py      # 浏览器打开 http://127.0.0.1:8901
python desktop.py  # 原生窗口
```

## 打包

```bash
pip install pyinstaller pywebview
pyinstaller --noconfirm --onedir --windowed --name "影野" --icon icon/icon.ico ^
  --add-data "luts;luts" --collect-all pillow_heif --collect-all rawpy ^
  --hidden-import webview.platforms.edgechromium --hidden-import webview.platforms.winforms ^
  --exclude-module tkinter desktop.py
```

> 用 onedir（文件夹版）而不是单文件：启动时间从 8.8 秒降到 2 秒。

## 说明

- AI 区域判断默认走**离线规则**（不需要 API key）；配置 `key.txt` 后可切换大模型
- 内部管线为 8 位，RAW 解码使用 16 位后降到 8 位
- 图片处理全部在本地完成，不上传任何服务器

## 许可

MIT
