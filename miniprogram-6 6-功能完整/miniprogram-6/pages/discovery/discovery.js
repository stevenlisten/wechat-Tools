const BLEManager = require('../../utils/ble')
const { isBluetoothSupported } = require('../../utils/util')

function ab2hex(buffer) {
  if (!buffer || buffer.byteLength === 0) return ''
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ')
}

// 车位锁 APP 蓝牙广播数据协议 V1.5 解析
// 广播包示例：04 09 4B524E 15 FF 00000001 0002 00 00000E 0066 01F5 01 04130D3A25
// 兼容两种格式：
//   完整 AD 包（27+ 字节）：自动搜索 0xFF 厂商数据段
//   仅厂商数据（≥20 字节）：直接从 byte 0 解析
function parseKRNBroadcast(buffer) {
  if (!buffer || buffer.byteLength === 0) return null
  const b = new Uint8Array(buffer)

  console.log('[KRN] advertisData len:', b.byteLength,
    'hex:', Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(' '))

  // 在 AD 结构链中搜索类型 0xFF（厂商自定义数据）
  let mfr = null
  let i = 0
  while (i < b.byteLength - 1) {
    const len = b[i]
    if (len === 0 || i + len >= b.byteLength) break
    const type = b[i + 1]
    if (type === 0xFF && len - 1 >= 20) {
      // 厂商数据位于 0xFF 类型字节之后，共 len-1 字节
      mfr = b.slice(i + 2, i + 2 + 20)
      break
    }
    i += 1 + len
  }

  // 未找到标准 AD 结构时，兼容微信直接给出厂商裸数据（≥20 字节）的情况
  if (!mfr && b.byteLength >= 20) {
    mfr = b.slice(0, 20)
  }

  if (!mfr) return null

  const pad = n => String(n).padStart(2, '0')

  // 协议字段（相对于厂商数据起始偏移，对应文档 byte 7-26）
  // mfr[0-3]  = 主机地址
  const masterAddr = ((mfr[0] << 24) | (mfr[1] << 16) | (mfr[2] << 8) | mfr[3]) >>> 0
  // mfr[4-5]  = 本机地址
  const localAddr = (mfr[4] << 8) | mfr[5]
  // mfr[6]    = 车位锁状态
  const lockRaw = mfr[6]
  const lockStatusText = lockRaw === 0x00 ? '降锁' : lockRaw === 0x01 ? '升锁'
    : ('0x' + lockRaw.toString(16).toUpperCase().padStart(2, '0'))
  const lockStatusClass = lockRaw === 0x01 ? 'krn-val-green' : 'krn-val-orange'
  // mfr[7-9]  = 泊位编号
  const berthNum = ((mfr[7] << 16) | (mfr[8] << 8) | mfr[9]) >>> 0
  const berthNumStr = String(berthNum).padStart(7, '0')
  // mfr[10-11] = 固件版本
  const fwVal = (mfr[10] << 8) | mfr[11]
  const firmwareVer = `${Math.floor(fwVal / 100)}.${Math.floor((fwVal % 100) / 10)}.${fwVal % 10}`
  // mfr[12-13] = 硬件版本
  const hwVal = (mfr[12] << 8) | mfr[13]
  const hardwareVer = `${Math.floor(hwVal / 100)}.${Math.floor((hwVal % 100) / 10)}.${hwVal % 10}`
  // mfr[14]   = 车位状态
  const parkStatus = mfr[14]
  const parkStatusText = parkStatus === 1 ? '有车' : '无车'
  const parkStatusClass = parkStatus === 1 ? 'krn-val-occupied' : 'krn-val-free'
  // mfr[15-19] = 时间（月、日、时、分、秒）
  const timeStr = `${pad(mfr[15])}-${pad(mfr[16])} ${pad(mfr[17])}:${pad(mfr[18])}:${pad(mfr[19])}`

  return {
    masterAddr: String(masterAddr),
    localAddr: String(localAddr),
    lockStatusText,
    lockStatusClass,
    berthNum: berthNumStr,
    firmwareVer,
    hardwareVer,
    parkStatus,
    parkStatusText,
    parkStatusClass,
    timeStr
  }
}

// 3 级颜色分类（用于 CSS 着色）
function getRssiLevel(rssi) {
  if (rssi >= -65) return 'strong'
  if (rssi >= -80) return 'medium'
  return 'weak'
}

// 5 级信号格数（1~5）
function getRssiBars(rssi) {
  if (rssi >= -55) return 5
  if (rssi >= -65) return 4
  if (rssi >= -75) return 3
  if (rssi >= -85) return 2
  return 1
}

// 信号质量文字标签
function getRssiLabel(bars) {
  return ['极弱', '弱', '一般', '良好', '优秀'][bars - 1]
}

const RSSI_MIN = -100
const RSSI_MAX = -30

Page({
  data: {
    isScanning: false,
    sortAsc: false,
    searchKeyword: 'krn',
    devices: [],
    filteredDevices: [],
    errMsg: '',
    totalFound: 0,
    rssiThreshold: RSSI_MIN,
    sliderPercent: 0
  },

  _deviceMap: {},
  _sliderRect: null,
  _pendingUpdate: false,
  _refreshTimer: null,

  onShow() {
    this.getTabBar()?.setSelected(0)
    // 刷新每个设备的连接状态（从 globalData 读取）
    this._refreshConnectionStates()
    // 若正在扫描，恢复刷新定时器
    if (this.data.isScanning) {
      this._startRefreshTimer()
    }
  },

  onHide() {
    this._stopRefreshTimer()
  },

  onUnload() {
    this._cleanup()
  },

  // 根据 globalData.devices 刷新列表中每个设备的 deviceState
  _refreshConnectionStates() {
    this._filterDevices()
  },

  _computeState(deviceId, globalDevices) {
    const gd = globalDevices[deviceId]
    if (!gd) return 'idle'
    if (gd.connected) return 'connected'
    if (gd.connecting) return 'connecting'
    return 'idle'
  },

  // ===== 初始化蓝牙适配器 =====
  _openAdapter() {
    return new Promise((resolve, reject) => {
      wx.openBluetoothAdapter({
        success: () => resolve(),
        fail: (err) => {
          let msg = '蓝牙初始化失败，请检查设备'
          if (err.errCode === 10001) msg = '请先开启手机蓝牙'
          else if (err.errCode === 10009) msg = '系统蓝牙异常，请重启后重试'
          this.setData({ errMsg: msg })
          reject(err)
        }
      })
    })
  },

  // ===== 合并扫描/停止为单个切换按钮 =====
  async toggleScan() {
    if (this.data.isScanning) {
      this.stopScan()
    } else {
      await this.startScan()
    }
  },

  // ===== 开始扫描 =====
  async startScan() {
    this._deviceMap = {}
    this.setData({ devices: [], filteredDevices: [], errMsg: '', totalFound: 0 })

    try {
      await this._openAdapter()
    } catch {
      wx.showToast({ title: this.data.errMsg || '蓝牙不可用', icon: 'none', duration: 2000 })
      return
    }

    wx.onBluetoothAdapterStateChange((res) => {
      if (!res.available && this.data.isScanning) {
        this.stopScan()
        this.setData({ errMsg: '蓝牙已关闭，扫描中断' })
        wx.showToast({ title: '蓝牙已关闭', icon: 'none' })
      }
    })

    wx.onBluetoothDeviceFound((res) => {
      res.devices.forEach(raw => {
        const id = raw.deviceId
        if (!id) return
        if (raw.connectable === false) return

        const name = (raw.name || raw.localName || '').trim() || '(未知设备)'
        const rssi = typeof raw.RSSI === 'number' ? raw.RSSI : -100
        const adv  = raw.advertisData ? ab2hex(raw.advertisData) : ''
        const existing = this._deviceMap[id]
        const bars = getRssiBars(rssi)

        // 名称包含 KRN 即视为车位锁设备（兼容短名 "KRN" 及全名 "KRN_Vehicle_Detector"）
        const isKRN = name.toUpperCase().includes('KRN')
        if (isKRN) {
          console.log('[KRN] 发现设备 name:', name, 'id:', id,
            'hasAdv:', !!raw.advertisData,
            'advLen:', raw.advertisData ? raw.advertisData.byteLength : 0)
        }
        const krnData = isKRN && raw.advertisData
          ? parseKRNBroadcast(raw.advertisData)
          : (existing ? existing.krnData : null)

        this._deviceMap[id] = {
          deviceId: id,
          name,
          mac: id,
          rssi,
          rssiLevel: getRssiLevel(rssi),
          rssiSignalBars: bars,
          rssiLabel: getRssiLabel(bars),
          adv: adv || (existing ? existing.adv : ''),
          isKRN,
          krnData
        }
      })
      this._pendingUpdate = true
    })

    wx.startBluetoothDevicesDiscovery({
      allowDuplicatesKey: true,
      success: () => {
        this.setData({ isScanning: true })
        this._startRefreshTimer()
      },
      fail: (err) => {
        const msg = err.errCode === 10012 ? '蓝牙扫描超时，请重试' : `扫描启动失败(${err.errCode})`
        this.setData({ errMsg: msg })
        wx.showToast({ title: msg, icon: 'none' })
      }
    })
  },

  // ===== 1 秒刷新定时器 =====
  _startRefreshTimer() {
    this._stopRefreshTimer()
    this._refreshTimer = setInterval(() => {
      if (!this._pendingUpdate) return
      this._pendingUpdate = false
      const devices = Object.values(this._deviceMap)
      this.setData({ devices, totalFound: devices.length })
      this._filterDevices()
    }, 1000)
  },

  _stopRefreshTimer() {
    if (this._refreshTimer) {
      clearInterval(this._refreshTimer)
      this._refreshTimer = null
    }
  },

  // ===== 停止扫描 =====
  stopScan() {
    if (!this.data.isScanning) return
    wx.offBluetoothDeviceFound()
    wx.stopBluetoothDevicesDiscovery({
      complete: () => this.setData({ isScanning: false })
    })
    this._stopRefreshTimer()
  },

  // ===== 完整清理 =====
  _cleanup() {
    wx.offBluetoothDeviceFound()
    wx.offBluetoothAdapterStateChange()
    wx.stopBluetoothDevicesDiscovery({ complete: () => {} })
    this._stopRefreshTimer()
    this.setData({ isScanning: false })
  },

  // ===== 排序切换 =====
  toggleSort() {
    this.setData({ sortAsc: !this.data.sortAsc })
    this._filterDevices()
  },

  // ===== 搜索过滤 =====
  onSearch(e) {
    this.setData({ searchKeyword: e.detail.value })
    this._filterDevices()
  },

  clearSearch() {
    this.setData({ searchKeyword: '' })
    this._filterDevices()
  },

  _filterDevices() {
    const { devices, searchKeyword, sortAsc, rssiThreshold } = this.data
    const globalDevices = getApp().globalData.devices
    let list = [...devices]

    const kw = searchKeyword ? searchKeyword.toLowerCase() : ''
    list = list.map(d => ({
      ...d,
      deviceState: this._computeState(d.deviceId, globalDevices)
    })).filter(d => {
      const matchRssi = d.rssi >= rssiThreshold
      const matchKeyword = !kw || d.name.toLowerCase().includes(kw) || d.mac.toLowerCase().includes(kw)
      return matchRssi && matchKeyword
    })

    list.sort((a, b) => {
      const aConn = a.deviceState === 'connected' ? 1 : 0
      const bConn = b.deviceState === 'connected' ? 1 : 0
      if (aConn !== bConn) return bConn - aConn
      return sortAsc ? a.rssi - b.rssi : b.rssi - a.rssi
    })

    this.setData({ filteredDevices: list })
  },

  // ===== RSSI 滑动条 =====
  onSliderTouchStart(e) {
    wx.createSelectorQuery()
      .select('#rssi-slider')
      .boundingClientRect((rect) => {
        if (!rect) return
        this._sliderRect = rect
        this._applySliderTouch(e.touches[0].clientX)
      })
      .exec()
  },

  onSliderTouchMove(e) {
    if (!this._sliderRect) return
    this._applySliderTouch(e.touches[0].clientX)
  },

  _applySliderTouch(clientX) {
    const rect = this._sliderRect
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const rssiThreshold = Math.round(RSSI_MIN + (RSSI_MAX - RSSI_MIN) * ratio)
    const sliderPercent = ratio * 100
    if (rssiThreshold === this.data.rssiThreshold) return
    this.setData({ rssiThreshold, sliderPercent })
    this._filterDevices()
  },

  resetRssiFilter() {
    this.setData({ rssiThreshold: RSSI_MIN, sliderPercent: 0 })
    this._filterDevices()
  },

  // ===== 连接/断开 按钮统一入口 =====
  onConnectBtnTap(e) {
    if (!isBluetoothSupported()) {
      wx.showModal({
        title: '平台限制',
        content: '当前 PC 端微信可能不支持或限制了蓝牙功能，请在手机端微信使用以获得完整体验。',
        showCancel: false
      })
      return
    }

    const { device } = e.currentTarget.dataset
    if (!device || !device.deviceId) return

    // 重新从 globalData 获取最新状态，防止 data-device 过期
    const globalDevices = getApp().globalData.devices
    const state = this._computeState(device.deviceId, globalDevices)

    console.log('Connect Tap:', device.deviceId, 'State:', state)

    if (state === 'connected') {
      this._doDisconnect(device.deviceId)
    } else if (state === 'idle') {
      this._doConnect(device)
    } else if (state === 'connecting') {
      wx.showToast({ title: '正在连接中...', icon: 'none' })
    }
  },

  async _doConnect(device) {
    const { deviceId } = device
    
    // 立即更新 UI
    this._updateDeviceState(deviceId, 'connecting')

    wx.showLoading({ title: '正在连接...', mask: true })

    try {
      await BLEManager.connect(device)
      wx.hideLoading()
      wx.showToast({ title: '连接成功', icon: 'success' })
      this._filterDevices()
    } catch (err) {
      wx.hideLoading()
      console.error('Connect Fail:', err)
      this._filterDevices()
      const msg = (err && err.userMsg) ? err.userMsg : '连接失败，请重试'
      wx.showModal({ title: '连接失败', content: msg, showCancel: false })
    }
  },

  _updateDeviceState(deviceId, state) {
    const list = this.data.filteredDevices
    const idx = list.findIndex(d => d.deviceId === deviceId)
    if (idx !== -1) {
      this.setData({ [`filteredDevices[${idx}].deviceState`]: state })
    }
  },

  _doDisconnect(deviceId) {
    wx.showModal({
      title: '断开连接',
      content: '确定断开与该设备的蓝牙连接？',
      confirmColor: '#FA5151',
      success: async (res) => {
        if (res.confirm) {
          await BLEManager.disconnect(deviceId)
          this._filterDevices()
        }
      }
    })
  }
})
