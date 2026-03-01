Component({
  data: {
    selected: 0,
    deviceConnected: false
  },

  methods: {
    onTabTap(e) {
      const { index, path } = e.currentTarget.dataset
      if (index === this.data.selected) return
      wx.switchTab({ url: path })
    },

    // 供各页面调用，更新选中状态和连接状态
    setSelected(index) {
      const devices = getApp().globalData.devices || {}
      const connected = Object.keys(devices).length > 0
      this.setData({ selected: index, deviceConnected: connected })
    }
  }
})
