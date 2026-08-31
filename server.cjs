/**
 * mockpay —— 真实模拟支付网关（H5 接入）
 *
 * 模拟微信支付 V3、支付宝 WAP、系统余额三种支付渠道的下单与查单接口，
 * 返回格式严格对照官方文档，方便美团商户后端(测试后端)按真实接入方式调用。
 * 以后对接真实支付平台时，只需把"请求 mockpay"替换为"请求真实平台"即可，
 * 前端无需任何改动。
 *
 * 端口：8095
 *
 * 渠道与对照的官方接口：
 *  微信(WeChat Pay V3): POST /wechat/v3/pay/transactions/h5  (下单)
 *                       GET  /wechat/v3/pay/transactions/out-trade-no/:out_trade_no (查单)
 *  支付宝(Alipay WAP):  POST /alipay/gateway.do  method=alipay.trade.wap.pay (下单)
 *                       POST /alipay/gateway.do  method=alipay.trade.query   (查单)
 *  系统余额(balance):   POST /balance/pay        (余额支付)
 *                       GET  /balance/query      (查询余额)
 */
const express = require('express')
const os = require('os')
const path = require('path')

const app = express()
const PORT = 8095
const HOST = '0.0.0.0'

app.use(express.json())
app.use(express.urlencoded({ extended: true }))
app.use(express.static(path.join(__dirname, 'public')))

// ---------- 访问地址 ----------
// PUBLIC_BASE 用于拼接收银台链接(paymentUrl)返回给前端，必须是"手机能访问"的地址。
// 优先级：PAY_PUBLIC_BASE 环境变量 > 自动探测的本机局域网 IP > localhost。
// 因此直接运行 `node server.cjs` 也会自动适配手机联调，无需手动指定。
function getLocalIPv4() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address
    }
  }
  return ''
}
const PUBLIC_BASE =
  process.env.PAY_PUBLIC_BASE ||
  (getLocalIPv4() ? `http://${getLocalIPv4()}:${PORT}` : `http://localhost:${PORT}`)
function absUrl(pathStr) {
  return new URL(pathStr, PUBLIC_BASE).toString()
}

// ---------- 交易存库（模拟支付平台侧的订单数据库） ----------
// tradeMap: out_trade_no -> { provider, amount, currency, status, createdAt, paidAt, transactionId, redirect }
// status 取值与微信 V3 对齐：NOTPAY / SUCCESS / CLOSED / USERPAYING / REVOKED / PAYERROR
const tradeMap = new Map()
// 简单余额钱包（模拟用户系统余额），key: userId
const walletMap = new Map()
walletMap.set('U001', 10000000) // 默认给 U001 预置 100000.00 元（单位:分）
let seq = 1

function genTradeNo() {
  return 'T-' + Date.now() + '-' + String(seq++).padStart(4, '0')
}

function getTrade(outTradeNo) {
  return tradeMap.get(outTradeNo)
}

function amountYuanToFen(yuan) {
  return Math.round(Number(yuan) * 100)
}
function amountFenToYuan(fen) {
  return (Number(fen) / 100).toFixed(2)
}

/**
 * 记录一笔新交易，初始状态 NOTPAY（未支付）
 */
function createTrade(provider, { out_trade_no, amount, redirect, description }) {
  const record = {
    provider,
    out_trade_no,
    description: description || '',
    amount_fen: amountYuanToFen(amount),
    currency: 'CNY',
    status: 'NOTPAY',
    createdAt: new Date().toISOString(),
    paidAt: null,
    transactionId: null,
    redirect: redirect || '',
    merchant: '',
  }
  tradeMap.set(out_trade_no, record)
  // 满一定时间内未支付自动关闭（模拟微信 2 小时，这里缩短方便测试，默认 60s 后关闭）
  setTimeout(() => {
    const cur = getTrade(out_trade_no)
    if (cur && cur.status === 'NOTPAY') {
      cur.status = 'CLOSED'
    }
  }, 60 * 1000)
  return record
}

// ---------- 校验签名（GET 参数中的 sign，模拟 RSA 验签，这里仅做占位校验） ----------
function signOk() {
  return true // 模拟平台验签通过；真实接入时后端会用微信/支付宝证书验签
}

// =====================================================================
// 微信支付 V3 · H5 下单
// 官网接口：POST /v3/pay/transactions/h5
// =====================================================================
app.post('/wechat/v3/pay/transactions/h5', (req, res) => {
  const body = req.body || {}
  const { appid, mchid, description, out_trade_no, notify_url, amount } = body
  if (signOk() === false) {
    return res.status(401).json({ code: 'SIGN_ERROR', message: '签名错误' })
  }
  if (!out_trade_no || !amount || typeof amount.total !== 'number') {
    return res.status(400).json({ code: 'PARAM_ERROR', message: '参数错误' })
  }

  // 收银台链接（放在模拟平台域名下，浏览器打开可见"微信收银台"）
  const h5Url = absUrl(`/cashier?provider=wechat&out_trade_no=${encodeURIComponent(out_trade_no)}&amount=${encodeURIComponent(amountFenToYuan(amount.total))}`)

  createTrade('wechat', {
    out_trade_no,
    amount: amountFenToYuan(amount.total),
    redirect: body.redirect_url || '',
    description,
  })

  // 微信 V3 H5 下单成功返回 prepay_id + h5_url
  res.json({
    code: 'SUCCESS',
    message: '成功',
    merchant_appid: appid,
    mchid,
    prepay_id: 'wx' + out_trade_no.slice(-22),
    out_trade_no,
    trade_type: 'MWEB',
    h5_url: h5Url,
  })
})

// =====================================================================
// 微信支付 V3 · 查单
// 官网接口：GET /v3/pay/transactions/out-trade-no/{out_trade_no}
// =====================================================================
app.get('/wechat/v3/pay/transactions/out-trade-no/:out_trade_no', (req, res) => {
  const trade = getTrade(req.params.out_trade_no)
  if (!trade) {
    return res.status(404).json({ code: 'ORDER_NOT_EXIST', message: '订单不存在' })
  }
  // 微信 V3 查单返回字段（与官方一致）
  res.json({
    appid: '',
    mchid: '',
    out_trade_no: trade.out_trade_no,
    transaction_id: trade.transactionId || undefined,
    trade_type: trade.provider === 'wechat' ? 'MWEB' : 'TRADE',
    trade_state: trade.status,
    trade_state_desc: tradeDesc(trade.status),
    banker_type: 'OTHERCARD',
    attach: '',
    success_time: trade.paidAt || undefined,
    payer: { openid: 'oUpF8uMuAJO_M2pxb1Q9zNjWeS6o' },
    amount: {
      total: trade.amount_fen,
      payer_total: trade.status === 'SUCCESS' ? trade.amount_fen : 0,
      currency: trade.currency,
      payer_currency: 'CNY',
    },
    scene_info: {},
    promotion_detail: [],
  })
})

function tradeDesc(status) {
  const map = {
    NOTPAY: '支付中',
    SUCCESS: '支付成功',
    CLOSED: '已关闭',
    USERPAYING: '用户支付中',
    REVOKED: '已撤销',
    PAYERROR: '支付失败',
  }
  return map[status] || '未知'
}

// =====================================================================
// 支付宝(WAP) · 下单
// 官网接口：POST /gateway.do  method=alipay.trade.wap.pay
// =====================================================================
app.post('/alipay/gateway.do', (req, res, next) => {
  const method = req.body.method || req.query.method
  if (method === 'alipay.trade.wap.pay') {
    return handleAlipayWapPay(req, res)
  }
  if (method === 'alipay.trade.query') {
    return handleAlipayQuery(req, res)
  }
  return next()
})

function handleAlipayWapPay(req, res) {
  const body = { ...req.body, ...req.query }
  const outTradeNo = body.out_trade_no
  const totalAmount = body.total_amount // 元
  if (!outTradeNo || !totalAmount) {
    return res.status(400).json({ code: '40004', message: 'Business Failed', sub_code: 'isv.invalid-parameter' })
  }

  createTrade('alipay', {
    out_trade_no: outTradeNo,
    amount: totalAmount,
    description: body.subject,
    redirect: body.redirect_url || '',
  })

  const payUrl = absUrl(`/cashier?provider=alipay&out_trade_no=${encodeURIComponent(outTradeNo)}&amount=${encodeURIComponent(totalAmount)}`)
  const form = `<form action="${payUrl}" method="get" id="alipayform" style="display:none;"></form><script>document.getElementById('alipayform').submit();</script>`

  res.set('Content-Type', 'text/html')
  res.send(form)
}

// 支付宝 · 查单
function handleAlipayQuery(req, res) {
  const body = { ...req.body, ...req.query }
  const trade = getTrade(body.out_trade_no)
  if (!trade) {
    return res.json({
      code: '40004',
      msg: 'Business Failed',
      sub_code: 'ACQ.TRADE_NOT_EXIST',
      sub_msg: '交易不存在',
      sign: 'MOCK_SIGN',
    })
  }
  const statusMap = { NOTPAY: 'WAIT_BUYER_PAY', SUCCESS: 'TRADE_SUCCESS', CLOSED: 'TRADE_CLOSED', USERPAYING: 'WAIT_BUYER_PAY' }
  res.json({
    code: '10000',
    msg: 'Success',
    sign: 'MOCK_SIGN',
    trade_no: trade.transactionId || '',
    out_trade_no: trade.out_trade_no,
    buyer_logon_id: 'demo**@alipay.com',
    trade_status: statusMap[trade.status] || 'WAIT_BUYER_PAY',
    total_amount: amountFenToYuan(trade.amount_fen),
    send_pay_date: trade.paidAt || '',
    buyer_pay_amount: trade.status === 'SUCCESS' ? amountFenToYuan(trade.amount_fen) : '0.00',
    point_amount: '0.00',
    invoice_amount: '0.00',
    receipt_amount: '0.00',
  })
}

// =====================================================================
// 系统余额 · 查询
// =====================================================================
app.get('/balance/query', (req, res) => {
  const userId = req.query.userId || 'U001'
  const balance = walletMap.get(userId) || 0
  res.json({
    code: 'SUCCESS',
    message: '查询成功',
    userId,
    balance_fen: balance,
    balance: amountFenToYuan(balance),
    updatedAt: new Date().toISOString(),
  })
})

// =====================================================================
// 系统余额 · 支付
// =====================================================================
app.post('/balance/pay', (req, res) => {
  const body = req.body || {}
  const { out_trade_no, userId, amount } = body
  const record = getTrade(out_trade_no)
  const userBalance = walletMap.get(userId || 'U001') || 0
  const costFen = amountYuanToFen(amount)

  if (!record) {
    return res.json({ code: 'FAIL', message: '订单不存在' })
  }
  if (userBalance < costFen) {
    return res.json({ code: 'NOT_ENOUGH', message: '余额不足', balance: amountFenToYuan(userBalance) })
  }

  walletMap.set(userId || 'U001', userBalance - costFen)
  record.status = 'SUCCESS'
  record.paidAt = new Date().toISOString()
  record.transactionId = 'BAL' + Date.now()
  record.provider = 'balance'

  res.json({
    code: 'SUCCESS',
    message: '支付成功',
    out_trade_no,
    transactionId: record.transactionId,
    trade_state: 'SUCCESS',
    balance: amountFenToYuan(walletMap.get(userId || 'U001')),
  })
})

// =====================================================================
// H5 收银台（模拟微信/支付宝收银台，输入支付密码完成支付）
// =====================================================================
app.get('/cashier', (req, res) => {
  const { provider, out_trade_no } = req.query
  const trade = getTrade(out_trade_no)
  if (!trade || trade.status !== 'NOTPAY') {
    return res.status(404).send('订单不存在或已失效')
  }
  res.sendFile(path.join(__dirname, 'public', 'cashier.html'))
})

// 收银台确认支付（模拟平台内部扣款成功）
app.post('/cashier/confirm', (req, res) => {
  const { out_trade_no, userId } = req.body
  const trade = getTrade(out_trade_no)
  if (!trade) {
    return res.status(404).json({ code: 'ORDER_NOT_EXIST', message: '订单不存在' })
  }
  if (trade.status === 'SUCCESS') {
    return res.json({ code: 'SUCCESS', message: '已支付', redirect: trade.redirect })
  }
  trade.status = 'SUCCESS'
  trade.paidAt = new Date().toISOString()
  trade.transactionId = (trade.provider === 'wechat' ? 'WX' : 'ALI') + Date.now()
  res.json({
    code: 'SUCCESS',
    message: '支付成功',
    out_trade_no,
    transactionId: trade.transactionId,
    trade_state: 'SUCCESS',
    redirect: trade.redirect,
  })
})

// 收银台取消支付
app.post('/cashier/cancel', (req, res) => {
  const { out_trade_no } = req.body
  const trade = getTrade(out_trade_no)
  res.json({ code: 'SUCCESS', message: '已取消', redirect: trade && trade.redirect ? trade.redirect + '&r=cancelled' : '' })
})

// 供商户后端使用的"创建交易"入口(内部聚合成微信/支付宝)，返回统一支付链接
app.post('/api/gw/create', (req, res) => {
  const body = req.body || {}
  const { provider, out_trade_no, amount, description, redirectUrl } = body
  const redirect = new URL(redirectUrl || `http://localhost:5173/pay/status?out_trade_no=${encodeURIComponent(out_trade_no)}`).toString()
  createTrade(provider === 'alipay' ? 'alipay' : 'wechat', {
    out_trade_no,
    amount,
    redirect,
    description,
  })
  const payUrl = absUrl(`/cashier?provider=${provider}&out_trade_no=${encodeURIComponent(out_trade_no)}&amount=${encodeURIComponent(amount)}`)
  res.json({
    code: 'SUCCESS',
    message: '下单成功',
    provider,
    out_trade_no,
    paymentUrl: payUrl,
    amounts: { total: amount },
  })
})

// 统一查单（供商户后端轮询；内部按 provider 分流到对应查询逻辑）
app.get('/api/gw/query', (req, res) => {
  const outTradeNo = req.query.out_trade_no
  const trade = getTrade(outTradeNo)
  if (!trade) {
    return res.status(404).json({ code: 'ORDER_NOT_EXIST', message: '订单不存在' })
  }
  res.json({
    code: 'SUCCESS',
    message: '查询成功',
    provider: trade.provider,
    out_trade_no: trade.out_trade_no,
    trade_state: trade.status,
    trade_state_desc: tradeDesc(trade.status),
    transactionId: trade.transactionId || '',
    amount: amountFenToYuan(trade.amount_fen),
    paidAt: trade.paidAt || null,
    createdAt: trade.createdAt,
  })
})

app.listen(PORT, HOST, () => {
  console.log(`[mockpay] 模拟支付网关已启动: ${PUBLIC_BASE}`)
  console.log(`[mockpay] 手机端请访问收银台链接: ${absUrl('/cashier?provider=wechat&out_trade_no=DEMO')}`)
})
