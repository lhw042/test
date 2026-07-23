# Mac 安装与使用说明

这份说明给对方电脑上的智能体使用。目标是在对方 Mac 上安装并运行「判断引擎训练器」。

## 一、安装方式选择

有两种用法：

| 用法 | 适合场景 | 对方是否需要安装 |
|---|---|---|
| 使用线上 Web 版 | 你已经部署到 Render，发网址给对方 | 不需要安装项目 |
| 本地 Mac 运行 | 对方想在自己电脑上跑一份 | 需要安装 Node.js 和拉取代码 |

如果只是让对方使用你的线上服务，直接看「二、线上 Web 版使用」。  
如果要在对方 Mac 上独立运行，继续看「三、本地安装」。

## 二、线上 Web 版使用

### 第 1 步：打开网站

1. 打开 Chrome 或 Safari。
2. 输入你提供的 Render 网址。
3. 如果浏览器弹出登录框：
   - Username 可以随便填，例如 `user`
   - Password 填你提供的访问密码

做完这步会看到「判断引擎训练器」页面。

### 第 2 步：上传题目截图

任选一种方式：

1. 点页面里的「上传题目截图」，选择本地图片。
2. 把图片直接拖进上传区域。
3. 先在 Mac 上截图，然后回到网页按 `Command + V` 粘贴。

做完这步会看到截图预览。

### 第 3 步：OCR 识别

1. 点击「OCR」。
2. 等待页面提示识别完成。
3. 检查题目文字和答案。
4. 如果识别错了，直接在输入框里手动修改。

做完这步会看到题目文字、题型和答案。

### 第 4 步：拆解题目

1. 确认题目文字不为空。
2. 确认答案已经填写，例如 `A`、`BCD`、`正确` 或 `错误`。
3. 点击「拆解题目」。

做完这步会生成一张复习卡，并自动加入题库。

### 第 5 步：复习

1. 在「复习」页查看当前题目。
2. 点击「翻答案」查看答案。
3. 记住了点「记住了」。
4. 没记住点「错了」。
5. 在「题库」页可以查看已有卡片。

## 三、本地安装

### 第 1 步：打开终端

1. 按 `Command + 空格`。
2. 输入 `Terminal` 或 `终端`。
3. 按回车打开。

做完这步会看到一个可以输入命令的窗口。

### 第 2 步：检查 Node.js

在终端输入：

```bash
node -v
```

如果显示类似：

```text
v20.x.x
```

说明 Node.js 已经可用。

如果提示 `command not found`，需要安装 Node.js 20 或更高版本。可以让对方从 Node.js 官网下载安装包，或使用 Homebrew 安装。

Homebrew 安装命令：

```bash
brew install node
```

安装后再次运行：

```bash
node -v
npm -v
```

预期结果：两个命令都能输出版本号。

### 第 3 步：下载项目

选择一个目录，例如桌面：

```bash
cd ~/Desktop
```

拉取 GitHub 仓库：

```bash
git clone https://github.com/lhw042/test.git
```

进入项目：

```bash
cd test/review-card-studio
```

做完这步后，当前目录应该是：

```text
.../test/review-card-studio
```

### 第 4 步：安装依赖

运行：

```bash
npm install
```

当前项目没有第三方依赖，但这一步可以让 npm 检查项目结构。

预期结果：没有红色报错。

### 第 5 步：配置接口密钥

复制示例配置：

```bash
cp .env.example .env
```

打开配置文件：

```bash
open -a TextEdit .env
```

在 `.env` 里至少填写一个密钥：

```bash
APINEBULA_API_KEY=这里填对方自己的接口密钥
```

如果本地不想生成图片，可以设置：

```bash
REVIEW_CARD_GENERATE_IMAGE=false
```

保存文件后关闭 TextEdit。

注意：不要把 `.env` 发给别人，也不要上传到 GitHub。

### 第 6 步：启动网站

方式 A：双击启动

1. 打开 Finder。
2. 进入 `test/review-card-studio`。
3. 双击 `启动复习网站.command`。
4. 如果 macOS 提示无法打开，右键点击文件，选择「打开」。

方式 B：终端启动

```bash
npm start
```

预期结果：

```text
Review Card Studio running at http://localhost:5177
```

然后打开浏览器访问：

```text
http://localhost:5177
```

### 第 7 步：本地版截图权限

如果要使用「区域截图」按钮，macOS 可能需要开启权限：

1. 打开「系统设置」。
2. 进入「隐私与安全性」。
3. 找到「屏幕录制」。
4. 给 Terminal、iTerm、Node 或 ToDesk 相关程序开启权限。
5. 重新打开终端和网站。

如果不想折腾权限，可以不用「区域截图」，直接上传、拖拽或粘贴截图。

## 四、常见问题

### 1. 打不开网页

检查终端是否还在运行。

如果终端关闭了，网站也会停止。重新运行：

```bash
cd ~/Desktop/test/review-card-studio
npm start
```

### 2. 提示端口被占用

说明 `5177` 已经被别的程序占用。可以换端口：

```bash
PORT=5178 npm start
```

然后访问：

```text
http://localhost:5178
```

### 3. OCR 或拆题失败

优先检查：

1. `.env` 里有没有填 `APINEBULA_API_KEY`。
2. API Key 是否还有额度。
3. 网络是否可以访问接口服务。
4. 图片是否太大。

### 4. 线上 Web 版和本地版有什么区别

| 功能 | 线上 Web 版 | 本地 Mac 版 |
|---|---|---|
| 上传图片 | 支持 | 支持 |
| 拖拽图片 | 支持 | 支持 |
| 粘贴截图 | 支持 | 支持 |
| 区域截图按钮 | 不支持 | 支持 |
| 监听截图文件夹 | 不支持 | 支持 |
| 是否需要安装项目 | 不需要 | 需要 |

## 五、给智能体的执行摘要

如果目标是本地安装，按这个命令顺序执行：

```bash
cd ~/Desktop
git clone https://github.com/lhw042/test.git
cd test/review-card-studio
node -v
npm install
cp .env.example .env
open -a TextEdit .env
npm start
```

然后让用户在 `.env` 中填写 API Key，再访问：

```text
http://localhost:5177
```

如果目标只是使用线上 Web 版，不要安装项目，直接打开 Render 网址，输入访问密码，然后上传或粘贴题目截图。
