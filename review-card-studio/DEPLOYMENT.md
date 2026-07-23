# 方案一：小范围 Web 部署

这套部署方案适合先把「判断引擎训练器」发成一个网址，给少量熟人使用。它保留当前 Node 后端和文件存储结构，用平台的持久磁盘保存题库与生成图片。

## 当前能力边界

- 支持：上传图片、拖拽图片、粘贴截图、OCR、拆题、生成记忆卡、复习题库。
- 不支持：服务器替用户调用 Mac 区域截图、监听用户电脑里的截图文件夹。
- 访问控制：使用一个共享访问密码，适合小范围使用；多人正式使用时应改成账号系统。
- 数据隔离：这版所有访问者共用同一个题库，不适合公开开放注册。

## 推荐平台

优先使用 Render 或 Railway 这类可以运行长期 Node 服务，并能挂载持久磁盘的平台。

不要直接用纯静态托管；这个项目需要运行 `server.js`。

## 必需环境变量

```bash
NODE_VERSION=20
REVIEW_CARD_WEB_MODE=true
REVIEW_CARD_ACCESS_PASSWORD=换成一个共享访问密码
REVIEW_CARD_STORAGE_DIR=/var/data
APINEBULA_BASE_URL=https://apinebula.com/v1
APINEBULA_TEXT_MODEL=gpt-5.5
APINEBULA_IMAGE_MODEL=gpt-image-2
APINEBULA_TEXT_API_KEY=你的文本模型密钥
APINEBULA_IMAGE_API_KEY=你的图片模型密钥
```

如果文本和图片使用同一个密钥，也可以只配置：

```bash
APINEBULA_API_KEY=你的统一密钥
```

## 启动命令

```bash
npm start
```

健康检查地址：

```text
/healthz
```

## Render 部署要点

1. 创建 Web Service。
2. Root Directory 选择 `review-card-studio`。
3. Build Command 可以留空或填：

```bash
npm install
```

4. Start Command 填：

```bash
npm start
```

5. 添加 Persistent Disk，挂载路径建议：

```text
/var/data
```

6. 环境变量里设置：

```bash
REVIEW_CARD_STORAGE_DIR=/var/data
REVIEW_CARD_WEB_MODE=true
REVIEW_CARD_ACCESS_PASSWORD=你的访问密码
```

7. 设置 AI API 相关环境变量。

## Railway 部署要点

1. 新建 Node 服务。
2. 项目目录指向 `review-card-studio`。
3. 添加 Volume，挂载到：

```text
/var/data
```

4. Start Command 使用：

```bash
npm start
```

5. 配置同样的环境变量。

## 发给别人使用

部署成功后，给对方：

```text
网址
共享访问密码
```

对方第一次打开时，浏览器会弹出基础认证窗口。用户名可以随便填，密码填 `REVIEW_CARD_ACCESS_PASSWORD`。

## 上线前检查

```bash
node --check server.js
npm start
```

打开：

```text
http://localhost:5177/healthz
```

确认返回：

```json
{"ok":true}
```

## 重要提醒

- 不要把 `.env`、`data/cards.json`、`data/inbox-settings.json`、`generated/`、`inbox/` 发到公开仓库。
- 共享密码不是正式账号系统，不能用于大规模公开服务。
- 持久磁盘要定期备份，否则平台磁盘误删会丢题库和图片。
- 如果将来要多人独立使用，需要升级到数据库、对象存储和用户登录。
