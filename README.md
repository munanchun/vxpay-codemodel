# mockpay —— 真实模拟微信/支付宝/余额支付网关（H5 接入）

本目录提供一个**独立运行**的模拟支付网关，其接口**严格对照微信支付 V3 与支付宝 WAP（手机网站）的官方文档格式**，用于在无真实商户号/证书的情况下，跑通「下单 → 收银台 → 查单轮询」的完整支付链路。

> 后续对接真实平台时，只需把后端 test-server 对 mockpay 的请求替换为对真实微信/支付宝的请求，**前端代码零改动**。

## 一、架构

```
┌─────────┐ 1.下单(选渠道) ┌────────────┐ 2.调平台下单 ┌─────────────────┐
│ 前端 H5  │ ─────────────▶ │ 商户后端     │ ───────────▶ │  mockpay 网关     │
│ Payment │ ◀───────────── │ test-server │ ◀─────────── │(微信V3/支付宝WAP)│
│ Popup   │  返回 paymentUrl│ (8081)      │ 4.浏览器跳转  │  (8095)          │
└────┬────┘                └────────────┘              └────────┬────────┘
     │ 3. onConfirm 拿到收银台链接后 window.location.href 跳转    │
     ▼                                                          │ 6.收银台内输入密码
┌───────────────────────┐                                       │   POST /cashier/confirm
│ mockpay 收银台页面      │ ◀────────────────────────────────────┘
│ public/cashier.html    │ 支付成功后回跳 → 前端 /pay/status
└───────────────────────┘
        ▲
        │                                                    ┌─────────────────────┐
        └──────────── 7.回跳前端支付状态页后 ─────────────────▶│ PayStatus.vue        │
                                                             │ 每 3s 轮询查单        │
                                                      8.GET /api/mall/mall_pay_status │
                                                             ▼                     │
                                                            商户后端(8081) → mockpay│
                                                                   ←──── 实时状态 ───┘
```

## 二、完整支付流程

1. 前端（`PaymentPopup.vue`）用户选择渠道：**微信 / 支付宝 / 系统余额**。
2. 点击「确认支付」→ 调商户后端 `POST /api/mall/mall_payment`，带上 `orderId / paymentMethod / totalAmount / callbackUrl / userId`。
3. 商户后端根据渠道：
   - **余额**：调 mockpay `POST /balance/pay` 即时扣款，直接返回成功。
   - **微信/支付宝**：调 mockpay `POST /api/gw/create` 下单，返回 `paymentUrl`（收银台链接）。
4. 前端拿到 `paymentUrl` 后 `window.location.href` 跳转到收银台（H5 同进程导航）。
5. 收银台页（`public/cashier.html`）输入 6 位支付密码 → `POST /cashier/confirm` 模拟平台扣款成功。
6. 收银台把订单标记为 `SUCCESS`，并**回跳**到下单时传的 `callbackUrl`（即前端 `/pay/status?out_trade_no=xxx`）。
7. 前端支付状态页（`PayStatus.vue`）进入**轮询**：每 3s 调 `GET /api/mall/mall_pay_status?orderId=xxx`。
8. 商户后端收到查单请求后调 mockpay `GET /api/gw/query`，返回实时 `trade_state`；前端刷新到 `SUCCESS` 即停止轮询展示成功。

> 用户在收银台取消时，收银台会回跳 `callbackUrl` 并追加 `&r=cancelled`，`PayStatus.vue` 据此展示「已取消」。

## 三、启动方式

### 1. 模拟支付网关（mockpay，端口 8095）

```bash
cd mockpay
# 本机调试（前端在桌面浏览器打开时）
node server.cjs

# 手机端联调：用局域网 IP，让手机能访问收银台
PAY_PUBLIC_BASE=http://192.168.0.166:8095 node server.cjs
```

### 2. 商户后端（test-server，端口 8081）

```bash
cd test-server
# 默认对接 http://localhost:8095，手机联调时改地址
PAY_GW_BASE=http://192.168.0.166:8095 node server.js
```

- `PAY_GW_BASE`：mockpay 网关地址（后端用，供货后端内部调用，默认 `http://localhost:8095`）。
- `PAY_PUBLIC_BASE`：收银台对外地址（mockpay 用它拼 `paymentUrl` 返回给前端，手机必须能访问，默认 `http://localhost:8095`）。

### 3. 前端（Vite，5173 https / 5178 http）

手机访问 `http://192.168.0.166:5178`。跳转收银台时使用的 `callbackUrl` 取自 `window.location.origin`，即前端自身地址，手机端自动正确回跳。

## 四、后端对外的商户接口（前端调用）

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| POST | `/api/mall/mall_payment` | 发起支付。入参 `{orderId, paymentMethod(wechat/alipay/balance), totalAmount, callbackUrl?, userId?, description?}`。返回 `data.paymentUrl`（收银台链接）或余额支付即时成功 |
| GET | `/api/mall/mall_pay_status?orderId=xxx` | 查单（轮询用）。返回 `data.tradeState`（SUCCESS/NOTPAY 等）、`provider`、`amount`、`paidAt` |
| GET | `/api/mall/mall_pay_methods` | 支付渠道列表（前端渲染三渠道按钮） |
| GET | `/api/mall/mall_balance?userId=xxx` | 查询用户系统余额 |
| POST | `/api/mall/mall_payment_confirm` | 兼容旧页面的即时确认（保留） |

## 五、mockpay 平台接口（对照官方文档格式）

| 渠道 | mockpay 接口 | 对照官方 |
| ---- | ------------ | -------- |
| 微信 | `POST /wechat/v3/pay/transactions/h5` | 微信支付 V3「H5 支付-下单」，返回 `h5_url` |
| 微信 | `GET /wechat/v3/pay/transactions/out-trade-no/:out_trade_no` | 微信 V3「查询订单」 |
| 支付宝 | `POST /alipay/gateway.do?method=alipay.trade.wap.pay` | 支付宝「手机网站支付」 |
| 支付宝 | `POST /alipay/gateway.do?method=alipay.trade.query` | 支付宝「统一收单查询」 |
| 余额 | `POST /balance/pay` / `GET /balance/query` | 自定义系统余额 |
| 统一入口 | `POST /api/gw/create` / `GET /api/gw/query` | 商户后端聚合调用（推荐），**无需感知渠道差异** |

> `server.js`（商户后端）走统一入口 `POST /api/gw/create` + `GET /api/gw/query`，一次对接即可；`server.cjs` 同时提供微信/支付宝原生格式接口，作为「完全贴近真实文档」的参考。

## 六、测试数据

- 默认用户 `U001` 系统余额 1000.00 元。
- 微信/支付宝收银台密码：任意 6 位数字。
- 演示收银台直达链接：`http://localhost:8095/cashier?provider=wechat&out_trade_no=DEMO`（需先通过下单接口创建该交易）。