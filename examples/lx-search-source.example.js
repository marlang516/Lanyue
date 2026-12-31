/*!
 * @name 示例 LX 搜索音源
 * @description 演示 LX 社区扩展动作：actions 声明 musicSearch 后可作为独立搜索/取流音源接入 lanyue
 * @version v1.0.0
 * @author lanyue
 * @homepage https://github.com/marlang516/lanyue
 */

const { EVENT_NAMES, request, on, send } = globalThis.lx

on(EVENT_NAMES.request, function (event) {
  if (event.action === 'musicSearch') {
    const info = event.info || {}
    return new Promise(function (resolve, reject) {
      const url = 'https://api.example.com/search?q=' + encodeURIComponent(info.keyword || '')
        + '&page=' + (info.page || 1)
      request(url, { method: 'get' }, function (err, resp, body) {
        if (err) return reject(err)
        if (!resp || resp.statusCode !== 200) return reject(new Error('HTTP ' + (resp && resp.statusCode)))
        const list = (body && body.list) || []
        resolve(list.map(function (s) {
          return {
            id: s.id,
            title: s.name,
            artist: s.artist,
            album: s.album,
            cover: s.cover,
            duration: s.duration,
            musicInfo: { songmid: s.id, name: s.name, singer: s.artist },
          }
        }))
      })
    })
  }
  if (event.action === 'musicUrl') {
    const info = event.info || {}
    const mid = (info.musicInfo && info.musicInfo.songmid) || ''
    if (!mid) return Promise.reject(new Error('缺少歌曲 id'))
    return new Promise(function (resolve, reject) {
      request('https://api.example.com/url?id=' + encodeURIComponent(mid) + '&type=' + (info.type || '128k'), {
        method: 'get',
      }, function (err, resp, body) {
        if (err) return reject(err)
        if (!resp || resp.statusCode !== 200 || !body || !body.url) return reject(new Error('取流失败'))
        resolve(body.url)
      })
    })
  }
  return Promise.reject(new Error('不支持的操作'))
})

send(EVENT_NAMES.inited, {
  status: true,
  sources: {
    wy: {
      name: '网易云音乐',
      type: 'music',
      actions: ['musicUrl', 'musicSearch'],
      qualitys: ['128k', '320k', 'flac'],
    },
  },
})
