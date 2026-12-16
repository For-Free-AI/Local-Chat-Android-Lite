# Local Chat Android Lite

**极致轻量的 Android 本地大模型对话客户端** —— 单 Activity + WebView 架构，Java 零第三方依赖，纯 arm64-v8a 设备设计，APK 仅约 45 KB。

这是 Local AI 工具链中的「极简 Frontend」：不内置任何模型、不依赖任何 SDK，只负责把你的本地 OpenAI 兼容推理服务（llama.cpp server、Ollama 兼容端点、LiteLLM 等）包装成一个好用、好看、可离线部署的对话 App。

> **下载安装**：请到本仓库 [Releases](../../releases) 页面下载**最新版本**的 `Chat_realease.apk`（唯一发布的版本）。本仓库的 `main` 分支只包含源码，不存放构建产物。

---

## 目录

- [功能特性](#功能特性)
- [界面与操作](#界面与操作)
- [快速开始](#快速开始)
- [服务端要求](#服务端要求)
- [设置项说明](#设置项说明)
- [关于音频/视频输入](#关于音视频输入)
- [从源码构建](#从源码构建)
- [项目结构](#项目结构)
- [自动化测试](#自动化测试)
- [技术架构](#技术架构)
- [版本历史](#版本历史)
- [已知限制](#已知限制)
- [许可](#许可)

---

## 功能特性

### 对话核心

| 功能 | 说明 |
|---|---|
| **SSE 流式输出** | 逐字显示回复，支持中途「停止生成」，断开连接不丢失已生成内容 |
| **OpenAI 协议** | 仅对接 `/v1/chat/completions`，兼容绝大多数本地推理服务 |
| **获取模型列表** | 一键请求 `/v1/models` 并回填模型名，无需手抄 |
| **上下文管理** | 可配置上下文轮数；超长时从 user 消息边界修剪，避免破坏对话结构 |
| **多会话** | 左侧栏新建/切换/搜索/重命名/删除会话，本地持久化 |
| **会话导出导入** | 导出为 Markdown 文件，也可从 JSON 导入备份 |
| **Prompt 快捷短语** | 常用提示词以胶囊按钮显示在输入区上方，一键填入 |
| **自动命名** | 会话首条消息自动截取前 12 字作为会话名 |

### 消息渲染

- **完整 Markdown**：标题、段落、嵌套列表、任务清单、引用、分隔线、表格（含对齐）、链接、粗斜体删除线
- **代码块**：语法语言标签 + 一键复制按钮
- **思考块**：`<think>` 内容自动折叠为「思考过程」，流式输出时自动展开、闭合后自动收起
- **表格**：横向可滚动，左下角「复制表格」按钮导出 TSV，可直接粘贴进 Excel/WPS/腾讯文档
- **长文本**：文本可选中复制（原生系统手柄）；长按弹出操作条（复制全文/重新生成/朗读/删除该轮）
- **纯文本复制**：操作条的复制会自动剥离 Markdown 标记与思考块，得到干净的纯文本
- **失败友好提示**：连接失败、地址解析失败、超时等错误均有中文解释，不再直接抛原始异常

### 附件（多模态）

- **拍照**：调用系统相机全分辨率拍摄（自研 ContentProvider 实现，零 androidx 依赖）
- **图片**：从相册选择，按 OpenAI Vision 格式（`image_url` + base64）发给模型；超过 2 MB 自动降采样压缩
- **文件**：读取文本内容（txt/md/代码等）拼入消息发送；上限 1 MB / 10 万字符，二进制文件自动拒绝
- **附件卡片**：缩略图预览 + 类型角标 + 删除按钮；点击缩略图进入全屏查看器
- **仅附件发送**：不输入文字只带附件也能发送，会话按文件名自动命名
- **历史优化**：只有最新一轮附件展开为多模态内容，历史轮次只发文本占位，避免重复上传图片撑爆上下文

### 外观与交互

- **主题**：跟随系统 / 深色 / 浅色。通过 Java 桥直接读取系统夜间模式（`Configuration.UI_MODE_NIGHT_MASK`），绕开部分 WebView 上 `prefers-color-scheme` 不随系统刷新的问题；状态栏、导航栏颜色与图标同步切换
- **字号**：小 / 中 / 大
- **全屏手势**：任意位置右滑呼出左侧会话栏、左滑呼出右侧设置栏，反向滑动关闭；40px 触发阈值、30px 竖滑容忍；输入框、附件区、表格、图片查看器内滑动不触发手势
- **暖黑 + 琥珀配色**：非模板化设计，深色底 `#121110`、琥珀 `#E8A54B`
- **TTS 朗读**：长按消息 → 朗读，支持停止

---

## 界面与操作

```
┌─────────────────────────────────────┐
│ ☰   新会话            状态点  ⚙   │  ← 顶栏：≡ 会话栏 / 状态点诊断 / ⚙ 设置栏
├─────────────────────────────────────┤
│                                     │
│            消息区域                 │  ← 长按消息：复制/重新生成/朗读/删除
│      （Markdown 渲染、代码复制）     │  ← 手指按住不动弹操作条；按住拖动可选中文本
│                                     │
├─────────────────────────────────────┤
│ [快捷短语胶囊…]                     │
│ [📎 附件卡片…（横滑、限高、可删）]   │
│ ┌───────────────────────┐ ┌──┐ ┌──┐│
│ │ 输入消息…             │ │📎│ │↑ ││  ← 📎 拍照/图片/文件
│ └───────────────────────┘ └──┘ └──┘│
└─────────────────────────────────────┘
```

| 操作 | 效果 |
|---|---|
| 右滑（左→右 ≥ 40px） | 呼出左侧会话栏 |
| 左滑（右→左 ≥ 40px） | 呼出右侧设置栏 |
| 面板打开后反向滑动 | 关闭面板 |
| 长按消息 550ms | 弹出操作条（复制 / 重新生成 / 朗读 / 删除该轮） |
| 长按后拖动消息 | 进入系统文本选择，可直接复制纯文本 |
| 点击状态点 | 查看连接诊断（延迟、最近成功/失败时间） |
| 点击图片缩略图 | 全屏查看，点任意处关闭 |
| 表格左下角「复制表格」 | 复制为 TSV 到剪贴板 |

---

## 快速开始

1. **下载安装**：到 [Releases](../../releases) 下载最新 `Chat_realease.apk`，在 Android 设备上安装（需允许安装未知来源应用）。
2. **启动本地推理服务**，例如：

   ```bash
   llama-server -m your-model.gguf --port 8000 -c 16384
   ```

3. **打开 App → 点右上角 ⚙**：
   - 服务地址填 `http://<服务所在IP>:8000/v1`（本机填 `http://localhost:8000/v1`，默认值）
   - 点「获取模型列表」自动回填模型名（服务需支持 `/v1/models`）
   - 按需调整温度、上下文轮数等；**更改即自动保存并生效**
4. **收起设置栏，开始对话**。左侧 ☰ 可新建会话、搜索历史。

> Android 9（API 28）及以上默认限制明文 HTTP，本应用已声明 `usesCleartextTraffic="true"`，可直连局域网 HTTP 服务。

---

## 服务端要求

- **协议**：OpenAI Chat Completions 兼容，端点为 `{服务地址}/chat/completions`
- **流式**：通过 `stream: true` 请求，解析标准 `data: {...}` SSE 帧
- **模型列表**：`GET {服务地址}/models`，返回 OpenAI 格式 JSON（可选，用于「获取模型列表」）
- **视觉**：图片附件以标准多模态格式发送：

  ```json
  {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,..."}}
  ```

  需要服务端加载了视觉权重（如 mmproj）并选择多模态模型。
- **超时设置**：设置中的「空闲超时」指**两次收到数据包之间的最长等待**，不是总生成时长。长文本推理建议在设置中调到 180–300 秒（最大 600，0 表示 300）。

---

## 设置项说明

| 设置项 | 范围 / 默认 | 说明 |
|---|---|---|
| 服务地址 | 默认 `http://localhost:8000/v1` | OpenAI 兼容端点根路径，末尾带 `/v1` |
| 模型名称 | 默认空 | 获取模型列表可自动回填；空值可能导致服务端报错 |
| 获取模型列表 | 按钮 | 位于模型名称下方，请求 `/v1/models` 并回填 |
| temperature | 0–2，默认 0.7 | 滑条调节，数值实时显示 |
| top_p | 0–1，默认 1 | 滑条调节 |
| max_tokens | 0–16384，默认 0（不限） | 滑条调节，0 表示不限制 |
| 上下文轮数 | 2–100，默认 20 | 滑条调节 |
| 空闲超时 | 0–600s，默认 0（=300s） | 两次数据包间的最长等待 |
| 字号 | 小 / 中 / 大 | 立即生效 |
| 主题 | 跟随系统 / 深色 / 浅色 | 默认跟随系统，切换实时生效 |
| 系统提示词 | 可选 | 作为 system 消息置于每次请求开头 |
| Prompt 快捷短语 | 每行一条 | 显示在输入区上方，点击填入 |
| 流式输出 | 开 / 关 | 关闭后一次性返回完整回复 |
| 恢复默认值 | 按钮 | 恢复除**服务地址、模型名称**外的所有设置 |

所有更改实时保存并立即生效：滑条拖动时生效但**不会收起设置栏**（方便连续调节），其他控件更改完成后自动收起。

---

## 关于音视频输入

应用早期版本曾提供语音输入，现已移除。原因与模型能力有关：

- 你常用的 **Gemma 3n (gemma-3n-e4b-it)** 确实原生支持音频输入，但**推理服务端必须实现对应的多模态输入通道**才能使用。
- 目前主流的本地推理后端（llama.cpp server、Ollama 的 OpenAI 兼容端点）**尚未支持 gemma-3n 的音频输入**，无法把音频数据送进模型。
- 视频输入同理：本地端需要视频编解码与视觉 token 化支持，当前后端普遍不具备。

因此本应用目前只支持**拍照 / 图片 / 文本文件**三类附件。当后端支持 `input_audio` 等标准字段后，可在上传菜单中以相同模式加回音频入口。

---

## 从源码构建

### 环境要求

- JDK 8+（`javac --release 8`）
- Android SDK：`platforms;android-34` + `build-tools;34.0.0`
- `zip`、`keytool`（JDK 自带）
- 可选：Node.js（运行冒烟测试）

设置 `ANDROID_HOME` 指向 SDK 根目录，或直接使用脚本默认路径 `/opt/android-sdk`。

### 一键构建

仓库提供 `build.sh`：

```bash
chmod +x build.sh
./build.sh
```

脚本完成：aapt2 编译资源 → aapt2 link（含 assets）→ javac 编译 Java → d8 生成 DEX → ZIP 打包 → zipalign 对齐 → apksigner 签名，产物为 `Chat_realease.apk`。

> 仓库内的签名脚本使用示例密钥（storepass/keypass 均为 `chat2026`，alias `chat`），**仅供个人自签测试使用**；正式分发请替换为自己的密钥库。

### 手动构建

```bash
P="$(pwd)"   # 本仓库根目录即项目根目录
BT=$ANDROID_HOME/build-tools/34.0.0
PLAT=$ANDROID_HOME/platforms/android-34/android.jar
BUILD=build

mkdir -p $BUILD/classes $BUILD/dex
$BT/aapt2 compile --dir $P/res -o $BUILD/res.zip
$BT/aapt2 link -o $BUILD/base.apk -I $PLAT --manifest $P/AndroidManifest.xml \
  -A $P/assets --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay $BUILD/res.zip
javac --release 8 -classpath $PLAT -d $BUILD/classes $P/java/com/chat/app/MainActivity.java
$BT/d8 --release --min-api 24 --lib $PLAT --output $BUILD/dex $BUILD/classes/com/chat/app/*.class
(cd $BUILD && cp dex/classes.dex . && zip -qj base.apk classes.dex)
keytool -genkeypair -keystore $BUILD/chat.keystore -alias chat -keyalg RSA \
  -keysize 2048 -validity 10000 -storepass chat2026 -keypass chat2026 \
  -dname "CN=Chat, OU=Local, O=Chat, C=CN"
$BT/zipalign -f 4 $BUILD/base.apk $BUILD/aligned.apk
$BT/apksigner sign --ks $BUILD/chat.keystore --ks-pass pass:chat2026 \
  --key-pass pass:chat2026 --out Chat_realease.apk $BUILD/aligned.apk
$BT/apksigner verify Chat_realease.apk
```

---

## 项目结构

```
.
├── AndroidManifest.xml          # 清单：权限、minSdk 24 / targetSdk 34
├── java/com/chat/app/
│   └── MainActivity.java        # 全部 Java 逻辑：WebView、网络 SSE、文件选择、
│                                #   TTS、拍照、分享、状态栏/夜间模式桥
├── assets/chat.html             # 全部 UI/CSS/JS：Markdown 渲染、会话管理、
│                                #   手势、主题、附件卡片等（约 64 KB）
├── res/
│   ├── mipmap-*/ic_launcher.png # 各密度应用图标
│   └── values/strings.xml       # 应用名称
├── test_boot.js                 # Node.js 冒烟测试（57 项，模拟 DOM 与 Android 桥）
├── build.sh                     # 一键构建脚本
└── README.md
```

### Java Bridge（`AndroidBridge`）

| 方法 | 用途 |
|---|---|
| `stream(id, url, method, body, timeoutMs)` | SSE 流式请求，回调 `__chunk` / `__done` / `__error` |
| `probe(id, url, timeoutMs)` | 整包读取，用于获取模型列表，回调 `__probeResult` / `__probeFail` |
| `cancel(reqId)` | 断开在途请求 |
| `takePhoto()` / `pickImage()` / `pickDoc()` | 拍照 / 选图 / 选文件，回调 `__att` |
| `ttsSpeak(text)` / `ttsStop()` | 语音朗读 |
| `shareText(text)` / `openUrl(url)` | 系统分享 / 外部浏览器 |
| `setStatusBarColor(color)` / `sysDark()` | 状态栏配色 / 系统夜间模式 |
| `pickFile()` / `hideKeyboard()` | 导入会话 / 收起键盘 |

---

## 自动化测试

```bash
node test_boot.js
```

测试在 Node.js 的 `vm` 沙箱中运行 `chat.html` 的脚本，模拟 DOM、localStorage、触摸事件与 Android 桥，**57 项断言**覆盖启动、流式渲染、思考块折叠、会话管理、主题迁移与跟随系统、手势阈值与排除区、附件处理、超时保留、Markdown/表格复制、参数 0 值等场景，防止回归。每次修改 UI 逻辑后请先跑通测试再构建。

---

## 技术架构

- **单 Activity + WebView**：所有 UI 由 `assets/chat.html` 承载，Java 侧只提供平台能力桥接
- **零第三方依赖**：不引入 OkHttp、Gson、androidx；网络用 `HttpURLConnection`，JSON 手写解析，拍照用自研 `ContentProvider`
- **回调协议**：JS 调用 Java 桥传入唯一请求 ID，Java 通过 `webView.evaluateJavascript` 回调对应 `__chunk/__done/__error/__att` 等全局函数
- **生命周期防护**：回调前检查 `isFinishing()` / `isDestroyed()`，避免 Activity 销毁后崩溃
- **持久层**：localStorage 保存设置与会话，无数据库、无外部存储写入

设计取舍：把复杂度集中在可热更新的 HTML/JS 层，Java 层保持最小稳定面，因而体积小于 50 KB、无 ABI 原生库、安装极快。

---

## 版本历史

| 版本 | versionCode | 主要变更 |
|---|---|---|
| v1.0–v1.2 | 1–3 | 初版：WebView 骨架、SSE 流式、多会话、长按操作、侧边栏 |
| v1.3 | 4 | 修复 async 吞异常与对象解构错误（早期版本无响应的根因） |
| v1.4 | 5 | Markdown、TTS、超时配置、Ollama 协议、会话搜索 |
| v1.5 | 6 | 渲染层重写：完整块级 Markdown、思考块折叠、代码块复制（另有 v1.5.1 修复探测 bug） |
| v1.6 | 8 | Java 专用探测桥、滚动跟随机制 |
| v1.7 | 9 | 回归单 OpenAI 协议、表格横滚、滚动/思考块修复 |
| v1.8 | 10 | 全屏滑动手势重写与 6 项加固 |
| v1.9 | 11 | 手势收键盘、40px 阈值、`localhost:8000` 默认地址、主题跟随系统、📎 上传 |
| v1.10 | 12 | 附件卡片与图片全屏查看、主题三项修复（迁移/状态栏图标/禁强制反色） |
| v1.11 | 13 | 附件区限高、文档卡去图标、附件区手势独立、sysDark 桥 |
| v1.12 | 14 | 超时中断保留部分内容、纯文本复制、表格 TSV 复制 |
| v1.13 | 15 | 复制交互回退、设置即改即生效、参数滑条化、修复 0 值 bug |
| **v1.14** | **16** | **滑条美化、滑条松手不收起设置栏、恢复默认值按钮**（当前 Release） |

> 仅最新版本作为 Release 发布；历史版本不单独提供安装包。

---

## 已知限制

- 仅面向本地/局域网 OpenAI 兼容服务，不接入任何云端厂商 API
- 音频/视频输入暂不支持（见[说明](#关于音视频输入)）
- 附件为一次性发送到模型，不上传任何服务器；文本附件上限 1 MB
- 大图片会经过有损降采样压缩（JPEG quality 85）
- 应用使用自签证书，覆盖安装时需保持同一签名

---

## 许可

本项目仅供个人学习与本地使用。你可以自由修改和分发，但需自行承担使用风险；推理服务与模型权重请遵循各自的许可协议。
