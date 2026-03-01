const BLEManager = require('../../utils/ble')

// 从消息文本中提取纯净的数据载荷
function extractPayload(text, type) {
  if (type === 'out') {
    const idx = text.indexOf(' › ')
    return idx !== -1 ? text.slice(idx + 3) : text
  }
  if (type === 'in') {
    const idx = text.indexOf(' ‹ ')
    return idx !== -1 ? text.slice(idx + 3) : text
  }
  return text
}

// 从消息文本中提取时间戳（格式：[HH:MM:SS.mmm]）
function extractTime(text) {
  const m = text.match(/^\[(\d{2}:\d{2}:\d{2})\.\d{3}\]/)
  return m ? m[1] : ''
}

// 将 deviceId 转换为合法的 WXML element id 前缀（仅保留字母数字）
function safeId(deviceId) {
  return deviceId.replace(/[^a-zA-Z0-9]/g, '')
}

// 构建单张卡片的显示数据
function buildCard(deviceId, dev, ci) {
  const idSafe = safeId(deviceId)

  // 合并 incoming + outgoing，按 msg.id 升序
  const merged = [...(dev.incoming || []), ...(dev.outgoing || [])].sort((a, b) => a.id - b.id)

  const allLogs = merged.map(m => ({
    id: m.id,
    type: m.type,
    text: m.text
  }))

  // 仅保留下发到设备的数据（type='out'）
  const dataLogs = merged
    .filter(m => m.type === 'out')
    .map(m => ({
      id: m.id,
      payload: extractPayload(m.text, m.type),
      time: extractTime(m.text),
      keyRaw: m.keyRaw || '',   // MD5 输入原始字符串
      key: m.key || '',          // AES-128 密钥（MD5前16位）
      encHex: m.encHex || ''    // 最终通过 BLE 发送的加密密文（HEX）
    }))

  const lastAll = allLogs.length ? allLogs[allLogs.length - 1].id : 0
  const lastData = dataLogs.length ? dataLogs[dataLogs.length - 1].id : 0

  return {
    deviceId,
    name: dev.name || '未知设备',
    sn: dev.sn || '--',
    connected: !!dev.connected,
    idSafe,
    allLogs,
    dataLogs,
    allScrollId: lastAll ? `al${idSafe}${lastAll}` : '',
    dataScrollId: ''
  }
}

Page({
  data: {
    cards: [],
    hasDevices: false
  },

  onShow() {
    this.getTabBar()?.setSelected(3)
    BLEManager.register((deviceId, type, data) => {
      if (type === 'rx' || type === 'tx') {
        this._appendMsg(deviceId, data)
      } else if (type === 'connected' || type === 'disconnected') {
        this._rebuildCards()
      }
    })
    this._rebuildCards()
  },

  onHide() {
    BLEManager.unregister()
  },

  onUnload() {
    BLEManager.unregister()
  },

  // 全量重建所有设备卡片（连接/断开时触发）
  _rebuildCards() {
    const devices = getApp().globalData.devices || {}
    const ids = Object.keys(devices)

    const cards = ids.map((id, ci) => buildCard(id, devices[id], ci))
    this.setData({
      cards,
      hasDevices: cards.length > 0
    })
  },

  // 增量追加单条消息（rx/tx 事件，避免全量重建）
  _appendMsg(deviceId, msg) {
    if (!msg) return
    const cards = this.data.cards
    const ci = cards.findIndex(c => c.deviceId === deviceId)
    if (ci === -1) {
      // 卡片不存在（可能刚连接），全量重建
      this._rebuildCards()
      return
    }

    const card = cards[ci]
    const idSafe = card.idSafe
    const prefix = `cards[${ci}]`

    const updates = {}

    // 追加到 allLogs（上限 300 条）
    const newAllItem = { id: msg.id, type: msg.type, text: msg.text }
    let newAll = [...card.allLogs, newAllItem]
    if (newAll.length > 300) newAll = newAll.slice(newAll.length - 300)
    updates[`${prefix}.allLogs`] = newAll
    updates[`${prefix}.allScrollId`] = `al${idSafe}${msg.id}`

    // 若是下发消息（type='out'），同步追加到 dataLogs（上限 150 条）
    if (msg.type === 'out') {
      const newDataItem = {
        id: msg.id,
        payload: extractPayload(msg.text, msg.type),
        time: extractTime(msg.text),
        keyRaw: msg.keyRaw || '',
        key: msg.key || '',
        encHex: msg.encHex || ''
      }
      let newData = [...card.dataLogs, newDataItem]
      if (newData.length > 150) newData = newData.slice(newData.length - 150)
      updates[`${prefix}.dataLogs`] = newData
    }

    this.setData(updates)
  },

  // 清空指定设备卡片的日志
  clearLogs(e) {
    const ci = e.currentTarget.dataset.ci
    const card = this.data.cards[ci]
    if (!card) return

    const app = getApp()
    const dev = app.globalData.devices[card.deviceId]
    if (dev) {
      dev.incoming = []
      dev.outgoing = []
    }

    this.setData({
      [`cards[${ci}].allLogs`]: [],
      [`cards[${ci}].dataLogs`]: [],
      [`cards[${ci}].allScrollId`]: ''
    })

    wx.showToast({ title: '日志已清空', icon: 'success', duration: 1200 })
  }
})
