# qqbot-openclaw-bridge

这是一个很轻量的 QQ ↔ OpenClaw 桥接项目。目的很简单：
- QQ 发消息 → OpenClaw 处理 → 回到 QQ
- 消息格式尽量不丢（文本、图片、语音、表情、分享等）
- 连接尽量稳（断线能自己恢复）

## 运行前准备

1) 安装依赖

```bash
pnpm i
```

2) 配置环境变量

复制一份示例：

```bash
cp .env.example .env
```

需要填的值：
- `OPENCLAW_GATEWAY_TOKEN`
- `OPENCLAW_DEVICE_ID`
- `OPENCLAW_DEVICE_PUBLIC_KEY`

> 这三项来自本机 OpenClaw 的身份文件和网关配置。

3) 运行

```bash
node index.js
```

## 热更新（开发用）

改动代码后会自动重启。并且加了保底重启策略（反复崩就延迟重启）。

```bash
pnpm dev
```

## 设计思路（简版）

- OneBot HTTP 接收消息（/onebot/event）
- OpenClaw Gateway 走 WS（connect + agent）
- QQ 回复走 OneBot HTTP API（send_private_msg）

## 已做的稳定性处理

- 去重只在 message_id 存在时启用，避免误丢
- 首条消息不再替换，保证历史真实
- WS 断线自动重连 + 发送队列缓冲
- QQ 回复会先做格式化，避免 Markdown 乱格式

## 多消息格式支持（常用）

目前会转成可读文本：
- text / image / voice / video / file
- face / emoji
- share / contact / location
- reply / @ / forward

图片会尝试下载并作为附件发给 OpenClaw（默认上限 5MB）。
若 URL 下载失败，会回退到 OneBot `get_image` 取真实地址再下载。
不认识的类型会显示为 [type] 占位。

## 一键启动（WSL 可选）

如果你希望在 WSL 一键启动 sign + qqbot：

```bash
wsl -d Ubuntu -- /home/langkeyo/automation/run-qqbot-stack.sh
```

日志输出：
- /tmp/sign.log
- /tmp/qqbot.log

## 心跳消息转发到 QQ（可选）

如果你希望把 OpenClaw 的心跳问候转到 QQ：

- heartbeat 只需要写入文件（每行一条）：
  `D:\openclaw\workspace\qqbot\.inbox\heartbeat.txt`
- qqbot 会监听这个文件并转发到最近活跃的 QQ 用户

> 记得先发一条 QQ 消息让系统记住你的 user_id。

## 目录说明（精简）

```
qqbot/
  adapter/        # 适配器（目前有 mock）
  bridge/         # OpenClaw 网关 + QQ 发送
  onebot/         # OneBot 消息规范化
  config/         # 配置
  index.js        # 入口
```

## 备注

这个项目主要目标是“稳”和“能用”，后续会根据实际使用再补功能。
