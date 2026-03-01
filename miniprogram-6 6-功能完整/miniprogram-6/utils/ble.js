/**
 * BLE 管理器 + 协议层集成
 *
 * 职责:
 *   1. BLE 连接/断开/发现特征值
 *   2. 原始数据分片发送（依据 MTU）
 *   3. 接收数据缓冲重组 + AES-128-ECB 解密 + JSON 解析
 *   4. 协议发送（加密 + 重试）
 *   5. 连接成功后自动执行初始化流程（时间同步 + 参数全量查询）
 */

const Protocol = require('./protocol')

// ===== 工具函数 =====
function ts() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `[${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}]`
}

let _msgId = 0

function mkMsg(type, text, extra) {
  return { id: ++_msgId, type, text, time: ts(), ...(extra || {}) }
}

// Uint8Array → 大写十六进制字符串（空格分隔）
function toHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')
}

// ===== 多设备 BLE 管理器 =====
const BLEManager = {
  // 回调: (deviceId, type, data) => {}
  // type: 'step' | 'connected' | 'disconnected' | 'rx' | 'tx' | 'mtu' | 'error' | 'info_update'
  _cb: null,

  // 待响应的请求队列: { deviceId, id, resolve, reject, timer }[]
  _pending: [],

  // BLE 接收缓冲区: { [deviceId]: { bytes: Uint8Array, timer: any } }
  _rxBuf: {},

  register(cb) { this._cb = cb },
  unregister() { this._cb = null },

  _notify(deviceId, type, data) {
    if (this._cb) {
      try { this._cb(deviceId, type, data) } catch (e) {}
    }
  },

  _app() { return getApp() },
  _dev(id) { return this._app().globalData.devices[id] },

  _sysLog(id, text) {
    const msg = mkMsg('sys', `${ts()} # ${text}`)
    const dev = this._dev(id)
    if (dev) dev.incoming.push(msg)
    this._notify(id, 'rx', msg)
  },

  _addRx(id, text, rawHex, key) {
    const extra = rawHex ? { rawHex, key: key || '' } : undefined
    const msg = mkMsg('in', `${ts()} ‹ ${text}`, extra)
    const dev = this._dev(id)
    if (dev) dev.incoming.push(msg)
    this._notify(id, 'rx', msg)
  },

  _addTx(id, text, key, encHex, keyRaw) {
    const extra = key ? { key, encHex: encHex || '', keyRaw: keyRaw || '' } : undefined
    const msg = mkMsg('out', `${ts()} › ${text}`, extra)
    const dev = this._dev(id)
    if (dev) dev.outgoing.push(msg)
    this._notify(id, 'tx', msg)
  },

  // ===== 连接设备 =====
  async connect(rawDevice, onProgress) {
    const app = this._app()
    const { deviceId, name } = rawDevice

    // 协议定义：SN = 主机地址 + 本机地址（拼接，无分隔符）
    // 优先从广播数据（krnData）中直接读取解析好的主机/本机地址
    // 例：主机 283001 + 本机 1 → SN = "2830011"
    const krnData = rawDevice.krnData || null
    let sn
    if (krnData && krnData.masterAddr && krnData.localAddr) {
      // 广播数据已解析，直接拼接（协议标准路径）
      sn = String(krnData.masterAddr) + String(krnData.localAddr)
    } else {
      // 兜底：从设备名中尝试提取 "数字-数字" 格式，再拼接
      const snMatch = (name || '').match(/(\d{3,})-(\d+)/)
      sn = snMatch
        ? (snMatch[1] + snMatch[2])
        : (name || deviceId).replace(/[^0-9]/g, '')
    }

    app.globalData.devices[deviceId] = {
      deviceId,
      name: name || '未知设备',
      mac: rawDevice.mac || deviceId,
      rssi: rawDevice.rssi || -100,
      sn,                  // 设备序列号（用于生成 AES 密钥）
      firstPacketSent: false, // 是否已发送第一包（时间同步包）
      initDone: false,         // 初始化流程是否已完成（为 true 后才允许 sendCmd）
      initFailed: false,       // 初始化是否彻底失败（需要重新连接）
      connected: false,
      connecting: true,
      connectStep: '初始化中...',
      mtuDisplay: '--',
      writeServiceId: '',
      writeCharId: '',
      writeType: 'write',
      notifyServiceId: '',
      notifyCharId: '',
      chunkSize: 20,
      outgoing: [],
      incoming: [],
      deviceInfo: {}  // 存储从设备读取的信息
    }

    if (!app.globalData.activeDeviceId) {
      app.globalData.activeDeviceId = deviceId
    }

    const step = (s) => {
      const d = this._dev(deviceId)
      if (d) d.connectStep = s
      this._notify(deviceId, 'step', s)
      if (onProgress) onProgress(s)
    }

    try {
      try {
        await this._wx(wx.openBluetoothAdapter, {})
      } catch (e) {}

      step('建立连接...')
      await this._wx(wx.createBLEConnection, { deviceId, timeout: 10000 })

      step('发现服务...')
      const { services } = await this._wx(wx.getBLEDeviceServices, { deviceId })

      step('发现特征值...')
      const chars = await this._discover(deviceId, services)

      const dev = this._dev(deviceId)
      if (!dev) throw new Error('设备已移除')
      Object.assign(dev, chars)

      if (chars.notifyCharId) {
        step('启用数据接收...')
        await this._wx(wx.notifyBLECharacteristicValueChange, {
          deviceId,
          serviceId: chars.notifyServiceId,
          characteristicId: chars.notifyCharId,
          state: true
        })
      }

      if (wx.getBLEDeviceMTU) {
        wx.getBLEDeviceMTU({
          deviceId,
          success: (r) => {
            const d = this._dev(deviceId)
            if (d) {
              d.chunkSize = Math.max(1, r.mtu - 3)
              d.mtuDisplay = `MTU ${r.mtu}`
            }
            this._notify(deviceId, 'mtu', r.mtu)
          }
        })
      }

      dev.connected = true
      dev.connecting = false
      dev.connectStep = ''

      this._sysLog(deviceId, `✓ 已连接: ${dev.name}`)
      if (chars.writeCharId) this._sysLog(deviceId, `✓ 写入特征: ...${chars.writeCharId.slice(-8).toUpperCase()}`)
      if (chars.notifyCharId) {
        const fki = Protocol.getFirstPacketKeyInfo(sn)
        this._sysLog(deviceId, `✓ 接收就绪 | SN: ${sn} | MD5原串: ${fki.raw} | 第一包密钥: ${fki.key}`)
      }

      this._notify(deviceId, 'connected', null)
      this._initListeners()

      // 延迟 2s 后启动初始化流程（等待设备稳定）
      setTimeout(() => this._initDevice(deviceId), 2000)

    } catch (err) {
      const msg = this._err(err)
      const d = this._dev(deviceId)
      if (d) { d.connected = false; d.connecting = false; d.connectStep = '' }
      delete app.globalData.devices[deviceId]
      if (app.globalData.activeDeviceId === deviceId) {
        const ids = Object.keys(app.globalData.devices)
        app.globalData.activeDeviceId = ids.length ? ids[0] : ''
      }
      this._notify(deviceId, 'error', msg)
      throw { userMsg: msg }
    }
  },

  // ===== 设备初始化流程 =====
  async _initDevice(deviceId) {
    const dev = this._dev(deviceId)
    if (!dev || !dev.connected) return

    this._sysLog(deviceId, '⟳ 开始初始化: 同步设备时间...')

    try {
      // ── Step 1: 第一包——设备时间同步（使用第一包密钥，最多重试3次）──
      // 流程：先组 JSON 明文 → 再用第一包密钥加密 → BLE 发送
      const timeStr = Protocol.getCurrentTimeStr()
      const timePacket = Protocol.buildWritePacket(Protocol.CMD.DEVICE_TIME, timeStr)
      // 第一包密钥：MD5(SN) 前16位
      const { raw: firstKeyRaw, key: firstKey } = Protocol.getFirstPacketKeyInfo(dev.sn)

      // 发送第一包（时间同步），发送失败最多重试3次
      let timeSyncOk = false
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const encHex = await this._sendEncrypted(deviceId, timePacket, firstKey)
          this._addTx(deviceId, timePacket, firstKey, encHex, firstKeyRaw)
          timeSyncOk = true
          break
        } catch (e) {
          if (attempt < 3) {
            this._sysLog(deviceId, `⚠ 时间同步重试 ${attempt}/3...`)
            await new Promise(r => setTimeout(r, 1000))
          }
        }
      }

      if (!timeSyncOk) {
        dev.initFailed = true
        throw new Error('设备时间同步失败，请重新连接')
      }

      // 等待设备对 ID:1016 的应答（协议：第一条应答后才切换到会话密钥）
      // 超时 2s 后也继续，避免卡死
      this._sysLog(deviceId, '⟳ 等待设备时间同步应答...')
      try {
        await this._waitResponse(deviceId, Protocol.CMD.DEVICE_TIME, 2000)
        this._sysLog(deviceId, `✓ 时间同步应答收到: ${timeStr}`)
      } catch (e) {
        this._sysLog(deviceId, `⚠ 时间同步应答超时，继续初始化 (${timeStr})`)
      }

      // 切换到会话密钥（协议：收到第一包应答后使用会话密钥）
      dev.firstPacketSent = true

      // ── Step 2: 全量参数查询（使用会话密钥）──
      // 流程：先组查询 JSON 明文 → 再用会话密钥加密 → BLE 发送
      // 会话密钥：MD5(SN + 月 + 日) 前16位
      const { raw: sessionKeyRaw, key: sessionKey } = Protocol.getSessionKeyInfo(dev.sn)
      this._sysLog(deviceId, `⟳ 查询设备参数 (共 ${Protocol.INIT_QUERY_IDS.length} 项) | 密钥MD5原串: ${sessionKeyRaw}`)

      for (const id of Protocol.INIT_QUERY_IDS) {
        if (!this._dev(deviceId)?.connected) break
        const qPacket = Protocol.buildQueryPacket(id)
        // _sendCmdCore 内部等待应答（最多 1000ms）+ 重试，自然提供发包间隔，无需额外延迟
        await this._sendCmdCore(deviceId, id, qPacket, sessionKey, sessionKeyRaw)
      }

      dev.initDone = true
      this._sysLog(deviceId, '✓ 初始化完成，可以开始操作设备')
      this._notify(deviceId, 'init_done', null)

    } catch (e) {
      const d = this._dev(deviceId)
      if (d) d.initFailed = true
      this._sysLog(deviceId, `⚠ 初始化失败: ${e.message || e}`)
      wx.showToast({ title: e.message || '初始化失败，请重新连接', icon: 'none', duration: 2500 })
      this._notify(deviceId, 'init_done', null)  // 也通知页面刷新状态
    }
  },

  // ===== 断开设备 =====
  async disconnect(deviceId) {
    const dev = this._dev(deviceId)
    if (dev && dev.notifyCharId) {
      wx.notifyBLECharacteristicValueChange({
        deviceId,
        serviceId: dev.notifyServiceId,
        characteristicId: dev.notifyCharId,
        state: false,
        complete: () => {}
      })
    }
    wx.closeBLEConnection({ deviceId, complete: () => {} })

    // 清理接收缓冲
    if (this._rxBuf[deviceId]) {
      clearTimeout(this._rxBuf[deviceId].timer)
      delete this._rxBuf[deviceId]
    }

    // 清理待响应队列
    this._pending = this._pending.filter(p => {
      if (p.deviceId === deviceId) { p.reject(new Error('disconnected')); return false }
      return true
    })

    const app = this._app()
    delete app.globalData.devices[deviceId]
    if (app.globalData.activeDeviceId === deviceId) {
      const ids = Object.keys(app.globalData.devices)
      app.globalData.activeDeviceId = ids.length ? ids[0] : ''
    }
    if (Object.keys(app.globalData.devices).length === 0) {
      wx.offBLEConnectionStateChange()
      wx.offBLECharacteristicValueChange()
      wx.closeBluetoothAdapter({ complete: () => {} })
    }
    this._notify(deviceId, 'disconnected', { spontaneous: false })
  },

  // ===== 内部：带重试的协议发送核心（不含 initDone 守卫，供 sendCmd 和初始化复用）=====
  /**
   * 加密发送 + 等待应答 + 失败重试
   *
   * 策略: 最多重试 3 次，每次等待应答 1000ms，超时后间隔 500ms 再发。
   *   - 第 1 次发送：记录到 TX 发送日志
   *   - 后续重试：TX 日志追加 [重试N/3] 标记，系统日志也同步输出，确保调试可见
   *   - 全部失败后返回 null，不抛出异常
   *
   * @param {string} deviceId
   * @param {number} cmdId    - 协议 ID，用于匹配设备应答
   * @param {string} jsonStr  - 明文 JSON 字符串
   * @param {string} key      - AES-128 密钥
   * @param {string} keyRaw   - 密钥原始推导串（用于日志）
   * @returns {Promise<object|null>}
   */
  async _sendCmdCore(deviceId, cmdId, jsonStr, key, keyRaw) {
    const MAX_RETRY = 3
    const RETRY_INTERVAL = 500
    for (let attempt = 1; attempt <= MAX_RETRY; attempt++) {
      try {
        const encHex = await this._sendEncrypted(deviceId, jsonStr, key)
        if (attempt === 1) {
          this._addTx(deviceId, jsonStr, key, encHex, keyRaw)
        } else {
          this._addTx(deviceId, `[重试${attempt}/${MAX_RETRY}] ${jsonStr}`, key, encHex, keyRaw)
        }
        const resp = await this._waitResponse(deviceId, cmdId, 1000)
        return resp
      } catch (e) {
        if (attempt < MAX_RETRY) {
          this._sysLog(deviceId, `⚠ 第${attempt}次无应答（${Protocol.formatPacketDesc(jsonStr)}），${RETRY_INTERVAL}ms 后重试...`)
          await new Promise(r => setTimeout(r, RETRY_INTERVAL))
        } else {
          this._sysLog(deviceId, `✗ 发送失败（已重试 ${MAX_RETRY} 次）: ${Protocol.formatPacketDesc(jsonStr)}`)
        }
      }
    }
    return null
  },

  // ===== 协议层发送（用户侧入口，含 initDone 守卫）=====
  /**
   * 发送协议命令
   *
   * 内部流程:
   *   1. buildWritePacket / buildQueryPacket  → 组装 JSON 明文字符串
   *   2. getSessionKey / getFirstPacketKey    → 生成 AES-128 密钥
   *   3. _sendCmdCore                         → 加密 + BLE 分片发送 + 等待应答 + 重试
   *
   * @param {string}  deviceId
   * @param {number}  cmdId   - 协议 ID（Protocol.CMD.*）
   * @param {string}  value   - 写入时的参数值，查询时传 null
   * @param {boolean} isWrite - true=写入(W)  false=查询(R)
   * @returns {Promise<object|null>} 设备应答的 para 对象，全部重试失败返回 null
   */
  async sendCmd(deviceId, cmdId, value, isWrite) {
    const dev = this._dev(deviceId)
    if (!dev || !dev.connected) throw new Error('设备未连接')

    // 协议要求：第一包必须是时间设置包（由 _initDevice 发送）
    // 在初始化完成前，拒绝一切用户指令，防止打乱握手流程
    if (!dev.initDone) {
      const msg = dev.initFailed ? '时间同步失败，请重新连接设备' : '设备初始化中，请稍候...'
      wx.showToast({ title: msg, icon: 'none', duration: 2000 })
      throw new Error(msg)
    }

    const jsonStr = isWrite
      ? Protocol.buildWritePacket(cmdId, value)
      : Protocol.buildQueryPacket(cmdId)

    const { raw: keyRaw, key } = dev.firstPacketSent
      ? Protocol.getSessionKeyInfo(dev.sn)
      : Protocol.getFirstPacketKeyInfo(dev.sn)

    return this._sendCmdCore(deviceId, cmdId, jsonStr, key, keyRaw)
  },

  // ===== 内部：发送加密数据（返回加密后的十六进制字符串，供调试日志使用）=====
  async _sendEncrypted(deviceId, jsonStr, key) {
    const dev = this._dev(deviceId)
    if (!dev || !dev.connected || !dev.writeCharId) throw new Error('设备不可写')

    const encrypted = Protocol.encryptPacket(jsonStr, key)
    const encHex = toHex(encrypted)
    const size = dev.chunkSize || 20

    for (let i = 0; i < encrypted.length; i += size) {
      const chunk = encrypted.slice(i, Math.min(i + size, encrypted.length))
      const buf = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength)
      await this._wx(wx.writeBLECharacteristicValue, {
        deviceId,
        serviceId: dev.writeServiceId,
        characteristicId: dev.writeCharId,
        value: buf,
        writeType: dev.writeType
      })
    }

    return encHex
  },

  // ===== 内部：等待指定 ID 的应答 =====
  _waitResponse(deviceId, cmdId, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending = this._pending.filter(p => p !== entry)
        reject(new Error('timeout'))
      }, timeoutMs)

      const entry = { deviceId, cmdId, resolve, reject, timer }
      this._pending.push(entry)
    })
  },

  // ===== 内部：处理接收到的原始 BLE 数据 =====
  _handleRxBytes(deviceId, newBytes) {
    if (!this._rxBuf[deviceId]) {
      this._rxBuf[deviceId] = { bytes: new Uint8Array(0), timer: null }
    }

    const buf = this._rxBuf[deviceId]

    // 拼接新数据
    const merged = new Uint8Array(buf.bytes.length + newBytes.length)
    merged.set(buf.bytes, 0)
    merged.set(newBytes, buf.bytes.length)
    buf.bytes = merged

    // 重置超时：200ms 后若无更多数据则尝试解密
    clearTimeout(buf.timer)
    buf.timer = setTimeout(() => this._processRxBuffer(deviceId), 200)
  },

  // ===== 内部：处理缓冲区中的完整数据包 =====
  _processRxBuffer(deviceId) {
    const buf = this._rxBuf[deviceId]
    if (!buf || buf.bytes.length === 0) return

    const bytes = buf.bytes
    buf.bytes = new Uint8Array(0)  // 清空缓冲

    const dev = this._dev(deviceId)
    if (!dev) return

    // 在解密前记录原始加密字节（十六进制）
    const rawHex = toHex(bytes)

    // 尝试所有可能的密钥解密（先尝试会话密钥，再尝试第一包密钥）
    const keysToTry = [
      Protocol.getSessionKey(dev.sn),
      Protocol.getFirstPacketKey(dev.sn)
    ]

    let jsonStr = null
    let usedKey = null
    for (const key of keysToTry) {
      if (bytes.length % 16 !== 0) continue
      jsonStr = Protocol.decryptPacket(bytes, key)
      if (jsonStr && jsonStr.includes('"para"')) {
        usedKey = key
        break
      }
      jsonStr = null
    }

    if (!jsonStr) {
      // 解密失败，当作原始文本处理（兼容未加密设备）
      const rawText = Array.from(bytes)
        .map(b => b >= 0x20 && b < 0x7F ? String.fromCharCode(b) : `\\x${b.toString(16).padStart(2, '0')}`)
        .join('')
      this._addRx(deviceId, rawText, rawHex, null)
      return
    }

    this._addRx(deviceId, Protocol.formatPacketDesc(jsonStr), rawHex, usedKey)

    const para = Protocol.parsePacket(jsonStr)
    if (!para) return

    // 将应答数据映射到 deviceInfo
    const mapped = Protocol.mapResponseToInfo(para.id, para.value)
    if (mapped && dev.deviceInfo) {
      dev.deviceInfo[mapped.key] = mapped.val
      if (mapped.raw !== undefined) {
        dev.deviceInfo[mapped.key + 'Raw'] = mapped.raw
      }
      this._notify(deviceId, 'info_update', {
        key: mapped.key,
        val: mapped.val,
        raw: mapped.raw,
        id: para.id
      })
    }

    // 通知待响应的 pending 请求
    const idx = this._pending.findIndex(
      p => p.deviceId === deviceId && p.cmdId === para.id
    )
    if (idx !== -1) {
      const entry = this._pending.splice(idx, 1)[0]
      clearTimeout(entry.timer)
      entry.resolve(para)
    }
  },

  // ===== 内部：初始化全局监听器 =====
  _initListeners() {
    wx.onBLEConnectionStateChange((res) => {
      if (res.connected) return
      const dev = this._dev(res.deviceId)
      if (!dev) return
      dev.connected = false
      dev.connecting = false
      this._sysLog(res.deviceId, '⚠ 连接已断开')

      const app = this._app()
      delete app.globalData.devices[res.deviceId]
      if (app.globalData.activeDeviceId === res.deviceId) {
        const ids = Object.keys(app.globalData.devices)
        app.globalData.activeDeviceId = ids.length ? ids[0] : ''
      }
      this._notify(res.deviceId, 'disconnected', { spontaneous: true })
      wx.showToast({ title: '设备已断开', icon: 'none' })
    })

    wx.onBLECharacteristicValueChange((res) => {
      const dev = this._dev(res.deviceId)
      if (!dev || !dev.connected) return
      const newBytes = new Uint8Array(res.value)
      this._handleRxBytes(res.deviceId, newBytes)
    })
  },

  // ===== 内部：发现特征值 =====
  async _discover(deviceId, services) {
    let ws = '', wc = '', wt = 'write', ns = '', nc = ''
    for (const svc of services) {
      let chars
      try {
        const r = await this._wx(wx.getBLEDeviceCharacteristics, { deviceId, serviceId: svc.uuid })
        chars = r.characteristics
      } catch { continue }
      for (const c of chars) {
        const p = c.properties
        if (!wc) {
          if (p.write)             { ws = svc.uuid; wc = c.uuid; wt = 'write' }
          else if (p.writeNoResponse) { ws = svc.uuid; wc = c.uuid; wt = 'writeNoResponse' }
        }
        if (!nc && (p.notify || p.indicate)) { ns = svc.uuid; nc = c.uuid }
      }
      if (wc && nc) break
    }
    return { writeServiceId: ws, writeCharId: wc, writeType: wt, notifyServiceId: ns, notifyCharId: nc }
  },

  // ===== 辅助 =====
  getDeviceIds() {
    return Object.keys(this._app().globalData.devices)
  },

  hasAnyDevice() {
    return this.getDeviceIds().length > 0
  },

  _wx(api, params) {
    return new Promise((resolve, reject) => api({ ...params, success: resolve, fail: reject }))
  },

  _err(e) {
    if (!e) return '未知错误'
    const m = {
      10000: '蓝牙不可用',
      10001: '蓝牙未开启',
      10003: '连接超时',
      10004: '操作不支持',
      10006: '连接已断开',
      10012: '操作超时'
    }
    return e.errCode ? (m[e.errCode] || `错误码 ${e.errCode}`) : (e.userMsg || e.errMsg || String(e))
  }
}

module.exports = BLEManager
