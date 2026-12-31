/**
 * 内置 LX 音源目录（在线一键安装）
 *
 * 设计约束：第三方 LX 音源脚本大多没有明确开源许可，因此**脚本本身不随安装包分发**。
 * 这里只保存目录条目（仓库 / 名称 / 说明 / 运行时拉取地址），用户点击安装时
 * 再从对应仓库的原始地址拉取脚本文本，经与手动导入完全相同的静态分析 + 沙箱
 * 校验后才落盘启用。目录来源与注册表见 reports/github-lx-music-sources.md。
 */

'use strict';

const MAX_CATALOG_SCRIPT_BYTES = 2 * 1024 * 1024;

const LX_CATALOG = Object.freeze([
  Object.freeze({
    id: 'pdone-allinone',
    name: '仓库音源整合',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/allinone/latest.js',
    description: '把 pdone 仓库里可用的多个来源合成一个：播放时自动寻找可用直链，失效自动切换。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'pdone-xinghai',
    name: '星海音乐源',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/xinghai/latest.js',
    description: '星海聚合接口音源，五平台支持，高音质优先。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'pdone-doubao',
    name: '豆包定制聚合音源',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/doubao/latest.js',
    description: '豆包定制的五平台聚合音源。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'pdone-huibq',
    name: 'Huibq 源',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js',
    description: '轻量的 Huibq lxmusic 源，五平台。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'pdone-suyin',
    name: '溯音音源',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/suyin/latest.js',
    description: '溯音音源，支持网易/QQ/酷我/咪咕四平台。',
    platforms: ['wy', 'tx', 'kw', 'mg'],
  }),
  Object.freeze({
    id: 'pdone-qingliang',
    name: '轻量音源',
    author: 'pdone',
    repo: 'pdone/lx-music-source',
    homepage: 'https://github.com/pdone/lx-music-source',
    url: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js',
    description: '四平台多源并行解析，体积小、启动快。',
    platforms: ['wy', 'tx', 'kw', 'kg'],
  }),
  Object.freeze({
    id: 'cdyuuu-xinghai',
    name: '星海音乐源（cdyUuu）',
    author: 'cdyUuu',
    repo: 'cdyUuu/lx-music-xinghai-source',
    homepage: 'https://github.com/cdyUuu/lx-music-xinghai-source',
    url: 'https://raw.githubusercontent.com/cdyUuu/lx-music-xinghai-source/main/xinghai-music-source.js',
    description: '聚合 GDAPI / ChKSz 接口的星海音乐源，网易/酷狗/QQ 高音质。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'lingeng-1010',
    name: '1010 音源',
    author: 'Lincoln',
    repo: 'Lingeng27/lx-music-1010-source',
    homepage: 'https://github.com/Lingeng27/lx-music-1010-source',
    url: 'https://raw.githubusercontent.com/Lingeng27/lx-music-1010-source/main/1010.js',
    description: '五大平台聚合直链音源，带直链音频校验与链路健康度排序。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
  Object.freeze({
    id: 'official-free-listen',
    name: 'Free listen（洛雪官方示例）',
    author: 'lyswhut',
    repo: 'lyswhut/lx-music-source',
    homepage: 'https://github.com/lyswhut/lx-music-source',
    url: 'https://raw.githubusercontent.com/lyswhut/lx-music-source/master/dist/lx-music-source.js',
    description: '洛雪音乐官方示例音源，需要自备网易云 token 才能播放 VIP 歌曲。',
    platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
  }),
]);

function getCatalogEntry(id) {
  return LX_CATALOG.find((e) => e.id === id) || null;
}

module.exports = {
  LX_CATALOG,
  getCatalogEntry,
  MAX_CATALOG_SCRIPT_BYTES,
};
