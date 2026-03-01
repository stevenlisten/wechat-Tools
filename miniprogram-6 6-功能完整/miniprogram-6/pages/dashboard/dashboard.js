// 地球半径（km）
const EARTH_R = 6371

// Haversine 公式计算两点距离（km）
function calcDist(lat1, lng1, lat2, lng2) {
  const toRad = d => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return EARTH_R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// 格式化距离文本
function fmtDist(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`
  return `${km.toFixed(2)} km`
}

// 在给定中心点附近 [minKm, maxKm] 随机偏移一个点（角度制）
function randomOffset(lat, lng, minKm, maxKm) {
  const dist = minKm + Math.random() * (maxKm - minKm)
  const angle = Math.random() * 2 * Math.PI
  const dLat = (dist * Math.cos(angle)) / EARTH_R * (180 / Math.PI)
  const dLng = (dist * Math.sin(angle)) / (EARTH_R * Math.cos((lat * Math.PI) / 180)) * (180 / Math.PI)
  return { lat: lat + dLat, lng: lng + dLng }
}

// 模拟设备基础信息
const DEVICE_TEMPLATES = [
  { id: 'DEV001', name: '智能地锁 A', online: true,  address: '中心路 102 号泊位' },
  { id: 'DEV002', name: '智能地锁 B', online: false, address: '环球港地下停车场 B2' },
  { id: 'DEV003', name: '智能地锁 C', online: true,  address: '商业街 05 号临时泊位' }
]

// 标记图标颜色（online/offline）
const MARKER_COLOR_ON  = '#07C160'
const MARKER_COLOR_OFF = '#AAAAAA'

Page({
  data: {
    // 用户位置
    userLat: 0,
    userLng: 0,
    locationReady: false,

    // 地图视角
    mapLat: 39.9042,
    mapLng: 116.4074,
    mapScale: 14,

    // 模拟设备列表（生成后缓存）
    mockDevices: [],

    // 搜索状态
    searchId: '',
    searching: false,
    hasSearched: false,
    lastSearchId: '',
    foundDevice: null,

    // 地图标记 & 路线
    markers: [],
    polyline: []
  },

  onShow() {
    this.getTabBar()?.setSelected(2)
    this._initLocation()
  },

  // ===== 获取位置并生成模拟设备 =====
  _initLocation() {
    if (this.data.locationReady) {
      this._refreshAllMarkers()
      return
    }
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const { latitude: lat, longitude: lng } = res
        const devices = this._buildMockDevices(lat, lng)
        const allMarkers = this._buildAllMarkers(devices)
        this.setData({
          userLat: lat,
          userLng: lng,
          locationReady: true,
          mapLat: lat,
          mapLng: lng,
          mapScale: 14,
          mockDevices: devices,
          markers: allMarkers,
          polyline: []
        })
      },
      fail: () => {
        // 降级：使用北京天安门作为默认坐标
        const lat = 39.9042
        const lng = 116.4074
        const devices = this._buildMockDevices(lat, lng)
        const allMarkers = this._buildAllMarkers(devices)
        this.setData({
          userLat: lat,
          userLng: lng,
          locationReady: true,
          mapLat: lat,
          mapLng: lng,
          mapScale: 14,
          mockDevices: devices,
          markers: allMarkers,
          polyline: []
        })
        wx.showToast({ title: '定位失败，使用默认坐标', icon: 'none', duration: 2000 })
      }
    })
  },

  // ===== 构建模拟设备（以用户为中心，分布在 0.5~2.5 km） =====
  _buildMockDevices(lat, lng) {
    return DEVICE_TEMPLATES.map((tpl, i) => {
      // 保证每次运行位置固定（用种子偏移），但仍在 3km 内
      const minKm = 0.4 + i * 0.5
      const maxKm = minKm + 0.8
      const { lat: dLat, lng: dLng } = randomOffset(lat, lng, minKm, maxKm)
      const km = calcDist(lat, lng, dLat, dLng)
      return {
        ...tpl,
        latitude: dLat,
        longitude: dLng,
        distance: km,
        distText: fmtDist(km)
      }
    })
  },

  // ===== 构建"所有设备"标记（初始化时显示全部） =====
  _buildAllMarkers(devices) {
    return devices.map((dev, i) => ({
      id: i + 1,
      latitude: dev.latitude,
      longitude: dev.longitude,
      title: `${dev.id} · ${dev.name}`,
      callout: {
        content: `${dev.id}\n${dev.online ? '在线' : '离线'} · ${dev.distText}`,
        color: dev.online ? MARKER_COLOR_ON : MARKER_COLOR_OFF,
        fontSize: 12,
        borderRadius: 6,
        bgColor: '#fff',
        padding: 8,
        display: 'BYCLICK'
      }
    }))
  },

  // ===== 刷新所有标记（定位已成功后刷新） =====
  _refreshAllMarkers() {
    const { mockDevices } = this.data
    if (!mockDevices.length) return
    this.setData({ markers: this._buildAllMarkers(mockDevices), polyline: [] })
  },

  // ===== 输入处理 =====
  onIdInput(e) {
    this.setData({ searchId: e.detail.value.trim().toUpperCase() })
  },

  // ===== 快捷标签点击 =====
  quickSearch(e) {
    const id = e.currentTarget.dataset.id
    this.setData({ searchId: id })
    this._doSearch(id)
  },

  // ===== 主搜索入口 =====
  handleSearch() {
    const { searchId } = this.data
    if (!searchId) {
      wx.showToast({ title: '请输入设备 ID', icon: 'none' })
      return
    }
    this._doSearch(searchId)
  },

  _doSearch(id) {
    this.setData({ searching: true, hasSearched: false, foundDevice: null, lastSearchId: id })

    // 模拟网络请求延迟
    setTimeout(() => {
      const { mockDevices, userLat, userLng } = this.data
      const dev = mockDevices.find(d => d.id === id)

      if (dev) {
        // 构建路线
        const polyline = [{
          points: [
            { latitude: userLat, longitude: userLng },
            { latitude: dev.latitude, longitude: dev.longitude }
          ],
          color: '#1677FF',
          width: 6,
          dottedLine: false,
          arrowLine: true
        }]

        // 高亮该设备标记
        const markers = this.data.mockDevices.map((d, i) => {
          const isTarget = d.id === id
          return {
            id: i + 1,
            latitude: d.latitude,
            longitude: d.longitude,
            title: `${d.id} · ${d.name}`,
            callout: {
              content: isTarget
                ? `📍 ${d.id}\n${d.online ? '在线' : '离线'} · ${d.distText}`
                : `${d.id} · ${d.distText}`,
              color: d.online ? MARKER_COLOR_ON : MARKER_COLOR_OFF,
              fontSize: isTarget ? 13 : 11,
              borderRadius: 8,
              bgColor: isTarget ? '#EBF5FF' : '#fff',
              padding: isTarget ? 10 : 6,
              display: isTarget ? 'ALWAYS' : 'BYCLICK'
            }
          }
        })

        const foundDevice = {
          ...dev,
          distanceText: fmtDist(dev.distance),
          latStr: dev.latitude.toFixed(5),
          lngStr: dev.longitude.toFixed(5)
        }

        // 地图视角移动到设备位置（稍微偏移，同时展示用户和设备）
        const midLat = (userLat + dev.latitude) / 2
        const midLng = (userLng + dev.longitude) / 2

        this.setData({
          searching: false,
          hasSearched: true,
          foundDevice,
          markers,
          polyline,
          mapLat: midLat,
          mapLng: midLng,
          mapScale: 14
        })
      } else {
        this.setData({
          searching: false,
          hasSearched: true,
          foundDevice: null,
          polyline: [],
          markers: this._buildAllMarkers(this.data.mockDevices)
        })
      }
    }, 600)
  },

  // ===== 重置地图视角到用户位置 =====
  resetView() {
    const { userLat, userLng } = this.data
    this.setData({
      mapLat: userLat,
      mapLng: userLng,
      mapScale: 14,
      polyline: [],
      foundDevice: null,
      hasSearched: false,
      searchId: '',
      markers: this._buildAllMarkers(this.data.mockDevices)
    })
  },

  // ===== 调用外部导航软件 =====
  startNavigation() {
    const { foundDevice } = this.data
    if (!foundDevice) return
    wx.openLocation({
      latitude: foundDevice.latitude,
      longitude: foundDevice.longitude,
      name: `${foundDevice.id} · ${foundDevice.name}`,
      address: foundDevice.address,
      scale: 16,
      fail: () => {
        wx.showToast({ title: '无法打开导航', icon: 'none' })
      }
    })
  }
})
