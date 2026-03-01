/**
 * 车位锁蓝牙通信协议层 V1.5
 *
 * 安全策略:
 *   - 通信协议：JSON 格式
 *   - 加解密：AES-128 ECB 模式，PKCS7 填充
 *   - 第一包密钥：MD5(主机地址 + 本机地址) 取前 16 位大写十六进制字符
 *   - 后续密钥：MD5(主机地址 + 本机地址 + 月份 + 日期) 取前 16 位
 *   - 可靠性：1s 未收到应答则重发，最多重试 10 次
 *
 * 协议数据包格式:
 *   { "para": { "ID": 1001, "Cmd": "R/W", "Flag": "S/R", "Status": "S/F", "Value": "..." } }
 */

const { md5 } = require('./md5')
const { encrypt, decrypt } = require('./aes-ecb')

// ========== 协议 ID 常量 ==========
const CMD = {
  DEVICE_TIME:       1016,  // 设备时间（连接后首发）
  PRODUCT_NAME:      1002,
  PRODUCT_TYPE:      1003,
  BERTH_NO:          1004,
  WORK_MODE:         1005,
  IP_ADDR:           1006,
  HEARTBEAT_TIME:    1008,
  SN:                1019,
  FACTORY_DATE:      1020,
  ACT_DATE:          1021,
  REPAIR_DATE:       1022,
  HW_VERSION:        1023,
  SW_VERSION:        1024,
  NB_REPORT_COUNT:   1025,
  TRIGGER_CNT:       1026,
  RUN_TIME:          1027,
  IMEI:              1028,
  IMSI:              1029,
  ICCID:             1030,
  V_BAT:             1031,
  SYS_REBOOT:        1011,
  NB_REBOOT:         1012,
  SELF_TEST:         1013,
  MANUAL_TRIGGER:    1040,
  MODULE_STATUS_M:   1036,
  MODULE_STATUS_A:   1037,
  MODULE_STATUS_R:   1038,
  MODULE_STATUS_N:   1039,
  SOLAR_VOLTAGE:     2001,
  DEVICE_FAULT:      2002,
  HW_FAULT:          2003,
  PARKING_NUM:       2004,
  CURRENT_ANGLE:     2005,
  MOTOR_TEMP:        2006,
  BATT_TEMP:         2007,
  CALLBACK_ANGLE:    2008,
  WARNING_ANGLE:     2009,
  RISING_LOCK:       2014,  // 升锁
  LOWER_LOCK:        2015,  // 降锁
  LOCK_STATE:        2016,
  ANGLE_CALIBRATION: 2017,
  VOICE_SWITCH:      2018,
  VOLUME_CONTROL:    2019,
  DETECT_MODE:             1015,
  REAL_TIME_LOG:           1032,
  DEVICE_TYPE:             2023,
  MAG_THRESHOLD:           2020,
  ANGLE_TRIGGER_THRESHOLD: 2021,
  RADAR_THRESHOLD:         2022,
  GPS_LOCATION:            1041,
}

// 连接后初始化查询的参数 ID 列表（按顺序）
const INIT_QUERY_IDS = [
  CMD.PRODUCT_NAME, CMD.PRODUCT_TYPE, CMD.BERTH_NO, CMD.WORK_MODE,
  CMD.IP_ADDR, CMD.HEARTBEAT_TIME, CMD.SN, CMD.FACTORY_DATE, CMD.ACT_DATE,
  CMD.REPAIR_DATE, CMD.HW_VERSION, CMD.SW_VERSION, CMD.NB_REPORT_COUNT,
  CMD.TRIGGER_CNT, CMD.RUN_TIME, CMD.IMEI, CMD.IMSI, CMD.ICCID, CMD.V_BAT,
  CMD.MODULE_STATUS_M, CMD.MODULE_STATUS_A, CMD.MODULE_STATUS_R, CMD.MODULE_STATUS_N,
  CMD.SOLAR_VOLTAGE, CMD.DEVICE_FAULT, CMD.HW_FAULT, CMD.PARKING_NUM,
  CMD.CURRENT_ANGLE, CMD.MOTOR_TEMP, CMD.BATT_TEMP, CMD.LOCK_STATE,
  CMD.REAL_TIME_LOG, CMD.MAG_THRESHOLD, CMD.ANGLE_TRIGGER_THRESHOLD, CMD.RADAR_THRESHOLD,
  CMD.GPS_LOCATION,
]

// ========== 密钥生成 ==========

/**
 * 标准化 SN：去除所有非数字字符，只保留纯数字
 *
 * 正常情况下 ble.js 在连接时已将 SN 拼接为纯数字（主机地址+本机地址，无分隔符），
 * 例如 主机283001 + 本机1 → "2830011"，此函数不会再做任何改变。
 * 兜底情况：若 SN 仍含字母前缀或连字符（如 "CRL83300013"），一律剥除非数字字符。
 */
function normalizeSn(sn) {
  return String(sn).replace(/[^0-9]/g, '')
}

/**
 * 生成第一包通信密钥
 *
 * 协议规则（V1.5 定义）：
 *   MD5(主机地址 + 本机地址) 取前 16 位十六进制字符作为 AES-128 密钥
 *
 * 示例：主机283001 + 本机1 → MD5("2830011") = 6B38B34E653A6C9B45884E50A94EFB4F
 *       → 密钥 = 6B38B34E653A6C9B
 *
 * "MD5前8位"：指 MD5 hex 串的前 8 个十六进制对（= 16 个 hex 字符），
 *             与后续密钥示例"691FAEF7697B1195"（16字符）含义一致。
 *
 * @param {string} sn - 已拼接的纯数字SN（主机+本机地址，无分隔符）
 */
function getFirstPacketKey(sn) {
  const hash = md5(normalizeSn(sn))
  return hash.substring(0, 16)
}

/**
 * 生成后续通信密钥（基于当天日期）
 *
 * 协议规则：MD5(主机地址 + 本机地址 + 月份 + 日期) 取前 16 位
 *
 * 示例：主机283001 + 本机1 + 2月26日 → MD5("2830011226") = 691FAEF7697B1195BADC9F97E5C4FB55
 *       → 密钥 = 691FAEF7697B1195
 *
 * @param {string} sn - 已拼接的纯数字SN
 */
function getSessionKey(sn) {
  const now = new Date()
  const month = String(now.getMonth() + 1)  // 不补零：1月→"1"，12月→"12"
  const day = String(now.getDate())
  const raw = normalizeSn(sn) + month + day
  const hash = md5(raw)
  return hash.substring(0, 16)
}

/**
 * 返回第一包密钥的完整推导信息
 * @returns {{ raw: string, key: string }}
 *   raw - MD5 的输入字符串（SN 纯数字）
 *   key - AES-128 密钥（MD5 结果前 16 位）
 */
function getFirstPacketKeyInfo(sn) {
  const raw = normalizeSn(sn)
  const key = md5(raw).substring(0, 16)
  return { raw, key }
}

/**
 * 返回会话密钥的完整推导信息
 * @returns {{ raw: string, key: string }}
 *   raw - MD5 的输入字符串（SN + 月 + 日）
 *   key - AES-128 密钥（MD5 结果前 16 位）
 */
function getSessionKeyInfo(sn) {
  const now = new Date()
  const month = String(now.getMonth() + 1)
  const day = String(now.getDate())
  const raw = normalizeSn(sn) + month + day
  const key = md5(raw).substring(0, 16)
  return { raw, key }
}

// ========== 数据包构建 ==========

/**
 * 构建查询数据包（Cmd: R）
 */
function buildQueryPacket(id) {
  return JSON.stringify({
    para: {
      ID: id,
      Cmd: 'R',
      Flag: 'S',
      Status: 'S',
      Value: ''
    }
  })
}

/**
 * 构建写入/设置数据包（Cmd: W）
 */
function buildWritePacket(id, value) {
  return JSON.stringify({
    para: {
      ID: id,
      Cmd: 'W',
      Flag: 'S',
      Status: 'S',
      Value: String(value)
    }
  })
}

/**
 * 解析设备应答 JSON
 * @returns {{ id: number, cmd: string, flag: string, status: string, value: string } | null}
 */
function parsePacket(jsonStr) {
  try {
    const obj = JSON.parse(jsonStr)
    const para = obj.para
    if (!para) return null
    return {
      id: Number(para.ID),
      cmd: para.Cmd,
      flag: para.Flag,
      status: para.Status,
      value: String(para.Value || '')
    }
  } catch (e) {
    return null
  }
}

// ========== 加解密封装 ==========

/**
 * 加密 JSON 字符串为字节数组
 * @param {string} jsonStr
 * @param {string} key - 16 字节 ASCII 密钥
 * @returns {Uint8Array}
 */
function encryptPacket(jsonStr, key) {
  return encrypt(jsonStr, key)
}

/**
 * 解密字节数组为 JSON 字符串
 * @param {Uint8Array} bytes
 * @param {string} key
 * @returns {string | null}
 */
function decryptPacket(bytes, key) {
  try {
    return decrypt(bytes, key)
  } catch (e) {
    return null
  }
}

// ========== 设备信息字段映射 ==========

/**
 * 将协议应答的 value 映射到 deviceInfo 对应字段
 * 返回 { fieldKey, displayValue }
 */
function mapResponseToInfo(id, value) {
  switch (id) {
    case CMD.PRODUCT_NAME:      return { key: 'productName', val: value }
    case CMD.PRODUCT_TYPE:      return { key: 'productType', val: value }
    case CMD.BERTH_NO:          return { key: 'berthNo', val: value }
    case CMD.WORK_MODE: {
      const modeMap = { '0': '全运行态', '1': '次运行态', '2': '待机', '3': '库存' }
      return { key: 'workMode', val: modeMap[value] || value, raw: value }
    }
    case CMD.IP_ADDR:           return { key: 'ipAddr', val: value }
    case CMD.SN:                 return { key: 'sn', val: value }
    case CMD.FACTORY_DATE:       return { key: 'factoryDate', val: value }
    case CMD.ACT_DATE:           return { key: 'actDate', val: value }
    case CMD.REPAIR_DATE:        return { key: 'repairDate', val: value }
    case CMD.HW_VERSION:         return { key: 'hwVersion', val: value }
    case CMD.SW_VERSION:         return { key: 'swVersion', val: value }
    case CMD.NB_REPORT_COUNT:    return { key: 'nbReportCount', val: value }
    case CMD.TRIGGER_CNT:        return { key: 'triggerCnt', val: value }
    case CMD.RUN_TIME: {
      const mins = parseInt(value) || 0
      const d = Math.floor(mins / 1440)
      const h = Math.floor((mins % 1440) / 60)
      const m = mins % 60
      return { key: 'runTime', val: `${d}天${h}小时${m}分` }
    }
    case CMD.IMEI:               return { key: 'imei', val: value }
    case CMD.IMSI:               return { key: 'imsi', val: value }
    case CMD.ICCID:              return { key: 'iccid', val: value }
    case CMD.V_BAT:              return { key: 'vBat', val: `${value}%` }
    case CMD.MODULE_STATUS_M:    return { key: 'moduleM', val: value === '0' ? '正常' : '异常' }
    case CMD.MODULE_STATUS_A:    return { key: 'moduleA', val: value === '0' ? '正常' : '异常' }
    case CMD.MODULE_STATUS_R:    return { key: 'moduleR', val: value === '0' ? '正常' : '异常' }
    case CMD.MODULE_STATUS_N:    return { key: 'moduleN', val: value === '0' ? '正常' : '异常' }
    case CMD.SOLAR_VOLTAGE: {
      const v = parseInt(value) || 0
      return { key: 'solarVoltage', val: `${(v / 10).toFixed(1)}V` }
    }
    case CMD.DEVICE_FAULT:       return { key: 'deviceFault', val: value === '00' ? '无故障' : `0x${value}` }
    case CMD.HW_FAULT:           return { key: 'hwFault', val: value === '00' ? '无故障' : `0x${value}` }
    case CMD.PARKING_NUM:        return { key: 'parkingNum', val: value }
    case CMD.CURRENT_ANGLE: {
      const a = parseInt(value) || 0
      return { key: 'currentAngle', val: `${(a / 10).toFixed(1)}°` }
    }
    case CMD.MOTOR_TEMP: {
      const t = parseInt(value) || 0
      return { key: 'motorTemp', val: `${(t / 10).toFixed(1)}°C` }
    }
    case CMD.BATT_TEMP: {
      const t = parseInt(value) || 0
      return { key: 'battTemp', val: `${(t / 10).toFixed(1)}°C` }
    }
    case CMD.LOCK_STATE:        return { key: 'lockState', val: value === '0' ? '降锁' : '升锁', raw: value }
    case CMD.DEVICE_TIME:        return { key: 'deviceTime', val: value.replace(';', ' ') }
    case CMD.DETECT_MODE: {
      const map = { '1': '地磁+雷达', '2': '仅地磁', '3': '仅雷达' }
      return { key: 'detectMode', val: map[value] || value }
    }
    case CMD.HEARTBEAT_TIME:          return { key: 'heartbeatTime', val: `${value}s` }
    case CMD.REAL_TIME_LOG:           return { key: 'realTimeLog', val: value === '1' ? '开启' : '关闭', raw: value }
    case CMD.MAG_THRESHOLD:           return { key: 'magThreshold', val: value }
    case CMD.ANGLE_TRIGGER_THRESHOLD: return { key: 'angleTriggerThreshold', val: value }
    case CMD.RADAR_THRESHOLD:         return { key: 'radarThreshold', val: value }
    case CMD.GPS_LOCATION:            return { key: 'gpsLocation', val: value }
    default:                          return null
  }
}

// ========== 协议包人性化描述（用于日志展示）==========

const _CMD_NAMES = {
  1002: '产品名称',   1003: '产品型号',   1004: '泊位号',     1005: '工作模式',
  1006: 'IP地址',     1008: '心跳间隔',   1011: '系统重启',
  1012: '网络重启',   1013: '设备自检',   1015: '检测模式',   1016: '设备时间',
  1019: '序列号',     1020: '生产日期',   1021: '激活日期',   1022: '维修日期',
  1023: '硬件版本',   1024: '软件版本',   1025: 'NB上报次数', 1026: '触发次数',
  1027: '运行时间',   1028: 'IMEI',       1029: 'IMSI',       1030: 'ICCID',
  1031: '电池电量',   1032: '实时日志',   1036: 'M模块状态',  1037: 'A模块状态',
  1038: 'R模块状态',  1039: 'N模块状态',  1040: '手动检测',
  2001: '太阳能电压', 2002: '设备故障',   2003: '硬件故障',   2004: '停车次数',
  2005: '当前角度',   2006: '电机温度',   2007: '电池温度',   2008: '回调角度',
  1041: 'GPS位置信息',
  2009: '预警角度',   2020: '磁场改变门限', 2021: '角度触发门限', 2022: '雷达触发门限',
  2014: '升锁',       2015: '降锁',       2016: '锁状态',     2017: '角度校准',
  2018: '语音开关',   2019: '音量控制',   2023: '设备类型',
}

/**
 * 将协议 JSON 字符串转为人类可读的操作描述
 * @param {string} jsonStr
 * @returns {string}
 */
function formatPacketDesc(jsonStr) {
  try {
    const p = JSON.parse(jsonStr).para
    if (!p) return jsonStr
    const name = _CMD_NAMES[Number(p.ID)] || `ID:${p.ID}`
    if (p.Flag === 'S') {
      return p.Cmd === 'W' ? `设置 ${name} → ${p.Value}` : `查询 → ${name}`
    }
    if (p.Flag === 'R') {
      if (p.Cmd === 'R') return p.Status === 'S' ? `${name} = ${p.Value}` : `查询失败：${name}`
      if (p.Cmd === 'W') return p.Status === 'S' ? `${name} 设置成功` : `${name} 设置失败`
    }
    return `${name} [${p.Cmd}/${p.Flag}]`
  } catch (e) {
    return jsonStr
  }
}

// ========== 获取当前时间字符串（用于 ID:1016 时间同步）==========
function getCurrentTimeStr() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return `${date};${time}`
}

module.exports = {
  CMD,
  INIT_QUERY_IDS,
  getFirstPacketKey,
  getSessionKey,
  getFirstPacketKeyInfo,
  getSessionKeyInfo,
  buildQueryPacket,
  buildWritePacket,
  parsePacket,
  encryptPacket,
  decryptPacket,
  mapResponseToInfo,
  formatPacketDesc,
  getCurrentTimeStr,
}
