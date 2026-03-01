const formatTime = date => {
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hour = date.getHours()
  const minute = date.getMinutes()
  const second = date.getSeconds()

  return `${[year, month, day].map(formatNumber).join('/')} ${[hour, minute, second].map(formatNumber).join(':')}`
}

const formatNumber = n => {
  n = n.toString()
  return n[1] ? n : `0${n}`
}

/**
 * 判断当前是否为支持蓝牙的环境 (排除部分 PC 环境)
 */
function isBluetoothSupported() {
  try {
    const info = wx.getSystemInfoSync()
    const platform = (info.platform || '').toLowerCase()
    // Windows/Mac 微信小程序蓝牙支持有限，且开发者工具环境也可能模拟异常
    // 这里可以根据实际测试情况调整
    return platform !== 'windows' && platform !== 'mac'
  } catch {
    return true // 默认返回支持，由 API 报错兜底
  }
}

module.exports = {
  formatTime,
  isBluetoothSupported
}
