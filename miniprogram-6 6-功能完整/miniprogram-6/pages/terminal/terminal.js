const BLEManager = require('../../utils/ble')
const Protocol = require('../../utils/protocol')

// 工作模式选项（对应协议 Value 0~3）
const WORK_MODE_OPTIONS = ['全运行态', '次运行态', '待机', '库存']

Page({
  data: {
    deviceTabs: [],
    activeDeviceId: '',
    activeDevice: null,
    hasDevices: false,

    // 设备信息（从协议读取后更新）
    deviceInfo: {
      productName:            '--',
      productType:            '--',
      sn:                     '--',
      berthNo:                '--',
      workMode:               '--',
      ipAddr:                 '--',
      heartbeatTime:          '--',
      hwVersion:              '--',
      swVersion:              '--',
      imei:                   '--',
      imsi:                   '--',
      iccid:                  '--',
      factoryDate:            '--',
      actDate:                '--',
      repairDate:             '--',
      nbReportCount:          '--',
      triggerCnt:             '--',
      runTime:                '--',
      vBat:                   '--',
      moduleM:                '--',
      moduleA:                '--',
      moduleR:                '--',
      moduleN:                '--',
      solarVoltage:           '--',
      deviceFault:            '--',
      hwFault:                '--',
      parkingNum:             '--',
      currentAngle:           '--',
      motorTemp:              '--',
      battTemp:               '--',
      lockState:              '--',
      lockStateRaw:           '-1',  // -1=未知, 0=降锁, 1=升锁
      detectMode:             '--',
      deviceTime:             '--',
      realTimeLog:            '--',
      magThreshold:           '--',
      angleTriggerThreshold:  '--',
      radarThreshold:         '--',
      gpsLocation:            '--',
    },

    // 参数设置（可编辑）
    editIpAddr:               '',
    editBerthNo:              '',
    editCallbackAngle:        '',
    editWarningAngle:         '',
    editHeartbeatTime:        '',
    editMagThreshold:         '',
    editAngleTriggerThreshold: '',
    editRadarThreshold:       '',

    // 实时日志开关
    realTimeLogEnabled: false,

    // 工作模式选择器
    workModes: WORK_MODE_OPTIONS,
    modeIndex: 0,

    // 语音设置
    voiceEnabled: true,
    voiceVolume: 10,

    // 升/降锁操作中状态
    lockLoading: false,

    // 日志
    incoming: [],
    outgoing: [],
    incomingAnchor: '',

    // 命令操作中状态
    cmdLoading: false,
    cmdLoadingText: '',
  },

  onShow() {
    this.getTabBar()?.setSelected(1)
    BLEManager.register((deviceId, type, data) => {
      this._onBLEEvent(deviceId, type, data)
    })
    this._refresh()
  },

  onHide() {
    BLEManager.unregister()
  },

  onUnload() {
    BLEManager.unregister()
  },

  // ===== 全量刷新 =====
  _refresh() {
    const app = getApp()
    const globalDevices = app.globalData.devices || {}
    const ids = Object.keys(globalDevices)
    const hasDevices = ids.length > 0

    const deviceTabs = ids.map(id => {
      const d = globalDevices[id]
      return { deviceId: id, name: d.name, connected: d.connected, active: id === app.globalData.activeDeviceId }
    })

    const activeId = app.globalData.activeDeviceId
    const activeDev = activeId ? globalDevices[activeId] : null

    const updates = {
      hasDevices,
      deviceTabs,
      activeDeviceId: activeId || '',
      activeDevice: activeDev ? this._buildActiveDevice(activeDev) : null,
      outgoing: activeDev ? [...activeDev.outgoing] : [],
      incoming: activeDev ? [...activeDev.incoming] : [],
    }

    if (activeDev) {
      updates.deviceInfo = this._mergeDeviceInfo(activeDev.deviceInfo || {})
      // 工作模式
      const rawMode = activeDev.deviceInfo.workModeRaw
      if (rawMode !== undefined) {
        updates.modeIndex = parseInt(rawMode) || 0
      }
      // 实时日志开关
      const rawLog = activeDev.deviceInfo.realTimeLogRaw
      if (rawLog !== undefined) {
        updates.realTimeLogEnabled = rawLog === '1'
      }
    }

    this.setData(updates)
    this._scrollToLatest()
  },

  // 将 globalData 中的 deviceInfo 合并到 Page data 中的默认值
  _mergeDeviceInfo(src) {
    const base = { ...this.data.deviceInfo }
    Object.keys(src).forEach(k => {
      if (src[k] !== undefined && src[k] !== null && src[k] !== '') {
        base[k] = src[k]
      }
    })
    return base
  },

  _buildActiveDevice(dev) {
    return {
      deviceId: dev.deviceId,
      name: dev.name,
      sn: dev.sn,
      connected: dev.connected,
      connecting: dev.connecting,
      connectStep: dev.connectStep,
      hasWriteChar: !!dev.writeCharId,
      initDone: !!dev.initDone,
      initFailed: !!dev.initFailed,
    }
  },

  // ===== BLE 事件回调 =====
  _onBLEEvent(deviceId, type, data) {
    const activeId = getApp().globalData.activeDeviceId
    if (deviceId !== activeId) return

    if (type === 'rx') {
      const incoming = [...this.data.incoming, data].slice(-200)
      this.setData({ incoming, incomingAnchor: `in-${data.id}` })
    } else if (type === 'tx') {
      const outgoing = [...this.data.outgoing, data].slice(-200)
      this.setData({ outgoing })
    } else if (type === 'info_update') {
      const updates = { [`deviceInfo.${data.key}`]: data.val }

      // 同步 raw 原始值（供 UI 状态判断用）
      if (data.raw !== undefined) {
        updates[`deviceInfo.${data.key}Raw`] = data.raw
      }
      this.setData(updates)

      // 工作模式选择器同步
      if (data.id === Protocol.CMD.WORK_MODE && data.raw !== undefined) {
        this.setData({ modeIndex: parseInt(data.raw) || 0 })
      }
      // 实时日志开关同步
      if (data.id === Protocol.CMD.REAL_TIME_LOG && data.raw !== undefined) {
        this.setData({ realTimeLogEnabled: data.raw === '1' })
      }
    } else if (type === 'connected' || type === 'disconnected' || type === 'init_done') {
      this._refresh()
    }
  },

  // ===== 设备标签切换 =====
  switchDevice(e) {
    const id = e.currentTarget.dataset.id
    if (id === this.data.activeDeviceId) return
    getApp().globalData.activeDeviceId = id
    this._refresh()
  },

  closeTab(e) {
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '断开设备',
      content: '确定断开蓝牙连接？',
      success: async (res) => {
        if (res.confirm) {
          await BLEManager.disconnect(id)
          this._refresh()
        }
      }
    })
  },

  goToScan() {
    wx.switchTab({ url: '/pages/discovery/discovery' })
  },

  // ===== 通用指令发送 =====
  async _sendCmd(label, cmdId, value, isWrite) {
    const { activeDeviceId } = this.data
    if (!activeDeviceId) {
      wx.showToast({ title: '请先连接设备', icon: 'none' })
      return
    }

    this.setData({ cmdLoading: true, cmdLoadingText: `${label}...` })
    wx.showLoading({ title: `${label}...`, mask: true })

    try {
      const resp = await BLEManager.sendCmd(activeDeviceId, cmdId, value, isWrite)
      wx.hideLoading()
      this.setData({ cmdLoading: false, cmdLoadingText: '' })

      if (resp === null) {
        wx.showToast({ title: `${label}无应答`, icon: 'none' })
      } else if (resp.status === 'S') {
        wx.showToast({ title: `${label}成功`, icon: 'success' })
      } else if (resp.status === 'F') {
        wx.showToast({ title: `${label}失败`, icon: 'none' })
      }
      return resp
    } catch (e) {
      // 仅连接异常（设备未连接/未初始化）会走到这里
      wx.hideLoading()
      this.setData({ cmdLoading: false, cmdLoadingText: '' })
      return null
    }
  },

  // ===== 升/降锁 =====
  async risingLock() {
    this.setData({ lockLoading: true })
    wx.showLoading({ title: '升锁中...', mask: true })
    try {
      const resp = await BLEManager.sendCmd(this.data.activeDeviceId, Protocol.CMD.RISING_LOCK, '1', true)
      wx.hideLoading()
      this.setData({ lockLoading: false })
      if (resp?.status === 'S') {
        wx.showToast({ title: '升锁指令已发送', icon: 'success' })
        // 主动查询锁状态更新
        setTimeout(() => this._queryLockState(), 1000)
      }
    } catch {
      wx.hideLoading()
      this.setData({ lockLoading: false })
      wx.showToast({ title: '升锁失败', icon: 'none' })
    }
  },

  async lowerLock() {
    this.setData({ lockLoading: true })
    wx.showLoading({ title: '降锁中...', mask: true })
    try {
      const resp = await BLEManager.sendCmd(this.data.activeDeviceId, Protocol.CMD.LOWER_LOCK, '1', true)
      wx.hideLoading()
      this.setData({ lockLoading: false })
      if (resp?.status === 'S') {
        wx.showToast({ title: '降锁指令已发送', icon: 'success' })
        setTimeout(() => this._queryLockState(), 1000)
      }
    } catch {
      wx.hideLoading()
      this.setData({ lockLoading: false })
      wx.showToast({ title: '降锁失败', icon: 'none' })
    }
  },

  async _queryLockState() {
    const { activeDeviceId } = this.data
    if (!activeDeviceId) return
    await BLEManager.sendCmd(activeDeviceId, Protocol.CMD.LOCK_STATE, null, false)
  },

  // ===== 核心控制按钮 =====
  sysReboot()    { this._sendCmd('设备重启', Protocol.CMD.SYS_REBOOT, '1', true) },
  nbReboot()     { this._sendCmd('网络重启', Protocol.CMD.NB_REBOOT, '1', true) },
  selfTest()     { this._sendCmd('设备自检', Protocol.CMD.SELF_TEST, '1', true) },
  calibrate()    { this._sendCmd('角度校准', Protocol.CMD.ANGLE_CALIBRATION, '1', true) },
  manualDetect() { this._sendCmd('手动检测', Protocol.CMD.MANUAL_TRIGGER, '1', true) },

  toggleVoice() {
    const next = !this.data.voiceEnabled
    this.setData({ voiceEnabled: next })
    this._sendCmd(next ? '语音开启' : '语音关闭', Protocol.CMD.VOICE_SWITCH, next ? '1' : '0', true)
  },

  onVolumeChange(e) {
    this.setData({ voiceVolume: e.detail.value })
  },

  onVolumeChanged(e) {
    const vol = e.detail.value
    this.setData({ voiceVolume: vol })
    this._sendCmd(`音量设置${vol}`, Protocol.CMD.VOLUME_CONTROL, String(vol), true)
  },

  // ===== 工作模式 =====
  onModeChange(e) {
    const idx = parseInt(e.detail.value)
    this.setData({ modeIndex: idx })
    this._sendCmd(`工作模式: ${WORK_MODE_OPTIONS[idx]}`, Protocol.CMD.WORK_MODE, String(idx), true)
  },

  // ===== 参数设置 =====
  onIpAddrInput(e)          { this.setData({ editIpAddr: e.detail.value }) },
  onBerthInput(e)           { this.setData({ editBerthNo: e.detail.value }) },
  onCallbackAngleInput(e)   { this.setData({ editCallbackAngle: e.detail.value }) },
  onWarningAngleInput(e)    { this.setData({ editWarningAngle: e.detail.value }) },
  onHeartbeatTimeInput(e)   { this.setData({ editHeartbeatTime: e.detail.value }) },
  onMagThresholdInput(e)    { this.setData({ editMagThreshold: e.detail.value }) },
  onAngleTriggerInput(e)    { this.setData({ editAngleTriggerThreshold: e.detail.value }) },
  onRadarThresholdInput(e)  { this.setData({ editRadarThreshold: e.detail.value }) },

  saveBerthNo() {
    const berth = this.data.editBerthNo.trim()
    if (!berth) { wx.showToast({ title: '请输入泊位号', icon: 'none' }); return }
    this._sendCmd('设置泊位号', Protocol.CMD.BERTH_NO, berth, true)
  },

  saveCallbackAngle() {
    const val = this.data.editCallbackAngle.trim()
    if (!val) return
    this._sendCmd('设置回调角度', Protocol.CMD.CALLBACK_ANGLE, val, true)
  },

  saveWarningAngle() {
    const val = this.data.editWarningAngle.trim()
    if (!val) return
    this._sendCmd('设置预警角度', Protocol.CMD.WARNING_ANGLE, val, true)
  },

  saveIpAddr() {
    const val = this.data.editIpAddr.trim()
    if (!val) { wx.showToast({ title: '请输入 IP地址:端口', icon: 'none' }); return }
    this._sendCmd('设置IP地址', Protocol.CMD.IP_ADDR, val, true)
  },

  saveHeartbeatTime() {
    const val = this.data.editHeartbeatTime.trim()
    if (!val) { wx.showToast({ title: '请输入心跳间隔', icon: 'none' }); return }
    this._sendCmd('设置心跳间隔', Protocol.CMD.HEARTBEAT_TIME, val, true)
  },

  saveMagThreshold() {
    const val = this.data.editMagThreshold.trim()
    if (!val) { wx.showToast({ title: '请输入磁场改变门限', icon: 'none' }); return }
    this._sendCmd('设置磁场改变门限', Protocol.CMD.MAG_THRESHOLD, val, true)
  },

  saveAngleTriggerThreshold() {
    const val = this.data.editAngleTriggerThreshold.trim()
    if (!val) { wx.showToast({ title: '请输入角度触发门限', icon: 'none' }); return }
    this._sendCmd('设置角度触发门限', Protocol.CMD.ANGLE_TRIGGER_THRESHOLD, val, true)
  },

  saveRadarThreshold() {
    const val = this.data.editRadarThreshold.trim()
    if (!val) { wx.showToast({ title: '请输入雷达触发门限', icon: 'none' }); return }
    this._sendCmd('设置雷达触发门限', Protocol.CMD.RADAR_THRESHOLD, val, true)
  },

  toggleRealTimeLog(e) {
    const enabled = e.detail.value
    this.setData({ realTimeLogEnabled: enabled })
    this._sendCmd(enabled ? '开启实时日志' : '关闭实时日志', Protocol.CMD.REAL_TIME_LOG, enabled ? '1' : '0', true)
  },

  // ===== 数据刷新（手动重新查询全部参数）=====
  async refreshAllParams() {
    const { activeDeviceId } = this.data
    if (!activeDeviceId) return

    const dev = getApp().globalData.devices[activeDeviceId]
    if (!dev?.connected) {
      wx.showToast({ title: '设备未连接', icon: 'none' })
      return
    }

    wx.showLoading({ title: '刷新参数...', mask: true })

    let failCount = 0
    for (const id of Protocol.INIT_QUERY_IDS) {
      if (!getApp().globalData.devices[activeDeviceId]?.connected) break
      const resp = await BLEManager.sendCmd(activeDeviceId, id, null, false)
      if (resp === null) failCount++
    }

    wx.hideLoading()
    if (failCount === 0) {
      wx.showToast({ title: '刷新完成', icon: 'success' })
    } else {
      wx.showToast({ title: `刷新完成，${failCount} 项无应答`, icon: 'none', duration: 2500 })
    }
  },

  // ===== 滚动到最新日志 =====
  _scrollToLatest() {
    const { incoming } = this.data
    if (incoming.length > 0) {
      const last = incoming[incoming.length - 1]
      this.setData({ incomingAnchor: `in-${last.id}` })
    }
  }
})
