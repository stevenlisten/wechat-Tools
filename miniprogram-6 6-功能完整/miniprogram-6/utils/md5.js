/**
 * MD5 哈希算法 (RFC 1321)
 * 输入字符串，返回大写十六进制 MD5 字符串
 * 例如: md5('2830011') => '6B38B34E653A6C9B45884E50A94EFB4F'
 */
function md5(input) {
  function safeAdd(x, y) {
    const lsw = (x & 0xFFFF) + (y & 0xFFFF)
    const msw = (x >> 16) + (y >> 16) + (lsw >> 16)
    return (msw << 16) | (lsw & 0xFFFF)
  }

  function rol(n, s) {
    return (n << s) | (n >>> (32 - s))
  }

  function cmn(q, a, b, x, s, t) {
    return safeAdd(rol(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b)
  }

  function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t) }
  function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t) }
  function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t) }
  function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t) }

  // 将字符串转换为 UTF-8 字节再填充成 MD5 所需的 32bit 字数组
  const raw = unescape(encodeURIComponent(input))
  const nblk = ((raw.length + 8) >> 6) + 1
  const blks = new Array(nblk * 16).fill(0)
  for (let i = 0; i < raw.length; i++) {
    blks[i >> 2] |= raw.charCodeAt(i) << ((i % 4) * 8)
  }
  blks[raw.length >> 2] |= 0x80 << ((raw.length % 4) * 8)
  blks[nblk * 16 - 2] = raw.length * 8

  let a = 0x67452301, b = 0xEFCDAB89, c = 0x98BADCFE, d = 0x10325476

  for (let i = 0; i < blks.length; i += 16) {
    const [oa, ob, oc, od] = [a, b, c, d]
    const w = blks.slice(i, i + 16)

    a = ff(a, b, c, d, w[0],   7, -680876936);  d = ff(d, a, b, c, w[1],  12, -389564586)
    c = ff(c, d, a, b, w[2],  17,  606105819);  b = ff(b, c, d, a, w[3],  22, -1044525330)
    a = ff(a, b, c, d, w[4],   7, -176418897);  d = ff(d, a, b, c, w[5],  12,  1200080426)
    c = ff(c, d, a, b, w[6],  17, -1473231341); b = ff(b, c, d, a, w[7],  22, -45705983)
    a = ff(a, b, c, d, w[8],   7,  1770035416); d = ff(d, a, b, c, w[9],  12, -1958414417)
    c = ff(c, d, a, b, w[10], 17, -42063);       b = ff(b, c, d, a, w[11], 22, -1990404162)
    a = ff(a, b, c, d, w[12],  7,  1804603682); d = ff(d, a, b, c, w[13], 12, -40341101)
    c = ff(c, d, a, b, w[14], 17, -1502002290); b = ff(b, c, d, a, w[15], 22,  1236535329)

    a = gg(a, b, c, d, w[1],   5, -165796510);  d = gg(d, a, b, c, w[6],   9, -1069501632)
    c = gg(c, d, a, b, w[11], 14,  643717713);  b = gg(b, c, d, a, w[0],  20, -373897302)
    a = gg(a, b, c, d, w[5],   5, -701558691);  d = gg(d, a, b, c, w[10],  9,  38016083)
    c = gg(c, d, a, b, w[15], 14, -660478335);  b = gg(b, c, d, a, w[4],  20, -405537848)
    a = gg(a, b, c, d, w[9],   5,  568446438);  d = gg(d, a, b, c, w[14],  9, -1019803690)
    c = gg(c, d, a, b, w[3],  14, -187363961);  b = gg(b, c, d, a, w[8],  20,  1163531501)
    a = gg(a, b, c, d, w[13],  5, -1444681467); d = gg(d, a, b, c, w[2],   9, -51403784)
    c = gg(c, d, a, b, w[7],  14,  1735328473); b = gg(b, c, d, a, w[12], 20, -1926607734)

    a = hh(a, b, c, d, w[5],   4, -378558);     d = hh(d, a, b, c, w[8],  11, -2022574463)
    c = hh(c, d, a, b, w[11], 16,  1839030562); b = hh(b, c, d, a, w[14], 23, -35309556)
    a = hh(a, b, c, d, w[1],   4, -1530992060); d = hh(d, a, b, c, w[4],  11,  1272893353)
    c = hh(c, d, a, b, w[7],  16, -155497632);  b = hh(b, c, d, a, w[10], 23, -1094730640)
    a = hh(a, b, c, d, w[13],  4,  681279174);  d = hh(d, a, b, c, w[0],  11, -358537222)
    c = hh(c, d, a, b, w[3],  16, -722521979);  b = hh(b, c, d, a, w[6],  23,  76029189)
    a = hh(a, b, c, d, w[9],   4, -640364487);  d = hh(d, a, b, c, w[12], 11, -421815835)
    c = hh(c, d, a, b, w[15], 16,  530742520);  b = hh(b, c, d, a, w[2],  23, -995338651)

    a = ii(a, b, c, d, w[0],   6, -198630844);  d = ii(d, a, b, c, w[7],  10,  1126891415)
    c = ii(c, d, a, b, w[14], 15, -1416354905); b = ii(b, c, d, a, w[5],  21, -57434055)
    a = ii(a, b, c, d, w[12],  6,  1700485571); d = ii(d, a, b, c, w[3],  10, -1894986606)
    c = ii(c, d, a, b, w[10], 15, -1051523);    b = ii(b, c, d, a, w[1],  21, -2054922799)
    a = ii(a, b, c, d, w[8],   6,  1873313359); d = ii(d, a, b, c, w[15], 10, -30611744)
    c = ii(c, d, a, b, w[6],  15, -1560198380); b = ii(b, c, d, a, w[13], 21,  1309151649)
    a = ii(a, b, c, d, w[4],   6, -145523070);  d = ii(d, a, b, c, w[11], 10, -1120210379)
    c = ii(c, d, a, b, w[2],  15,  718787259);  b = ii(b, c, d, a, w[9],  21, -343485551)

    a = safeAdd(a, oa); b = safeAdd(b, ob); c = safeAdd(c, oc); d = safeAdd(d, od)
  }

  function int32Hex(n) {
    let s = ''
    for (let j = 0; j < 4; j++) s += ('0' + ((n >> (j * 8)) & 0xFF).toString(16)).slice(-2)
    return s
  }

  return (int32Hex(a) + int32Hex(b) + int32Hex(c) + int32Hex(d)).toUpperCase()
}

module.exports = { md5 }
