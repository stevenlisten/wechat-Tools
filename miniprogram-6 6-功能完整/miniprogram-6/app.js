App({
  onLaunch() {
    this._initPermissions()
  },

  // 启动时静默预申请权限，减少后续弹窗打扰
  _initPermissions() {
    wx.getSetting({
      success: (res) => {
        const auth = res.authSetting

        // 定位权限：未决策过则静默申请（系统首次会弹一次）
        if (!auth['scope.userLocation']) {
          wx.authorize({ scope: 'scope.userLocation', fail: () => {} })
        }

        // 蓝牙适配器：直接 openAdapter，不弹任何自定义提示
        wx.openBluetoothAdapter({ fail: () => {} })
      },
      fail: () => {
        // getSetting 失败时也尝试直接打开适配器
        wx.openBluetoothAdapter({ fail: () => {} })
      }
    })
  },

  globalData: {
    // 多设备连接字典：{ deviceId: DeviceState }
    devices: {},
    // 当前在 terminal/dashboard 中激活查看的设备 ID
    activeDeviceId: ''
  }
})
