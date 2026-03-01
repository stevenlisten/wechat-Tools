Page({
  data: {
    account: '',
    password: '',
    rememberDevice: true,
    autoLogin: false,
    loading: false
  },

  onAccountInput(e) {
    this.setData({ account: e.detail.value })
  },

  onPasswordInput(e) {
    this.setData({ password: e.detail.value })
  },

  clearAccount() {
    this.setData({ account: '' })
  },

  clearPassword() {
    this.setData({ password: '' })
  },

  toggleRemember() {
    this.setData({ rememberDevice: !this.data.rememberDevice })
  },

  toggleAutoLogin() {
    this.setData({ autoLogin: !this.data.autoLogin })
  },

  handleLogin() {
    const { account, password } = this.data
    if (!account) {
      wx.showToast({ title: '请输入账号', icon: 'none' })
      return
    }
    if (!password) {
      wx.showToast({ title: '请输入密码', icon: 'none' })
      return
    }

    this.setData({ loading: true })

    // 模拟登录请求
    setTimeout(() => {
      this.setData({ loading: false })
      wx.switchTab({ url: '/pages/discovery/discovery' })
    }, 800)
  }
})
