'use strict';

/**
 * FR-D2 第 4 条：ID3 / 标签写入失败时音频文件不损坏或回滚
 *
 * 本机无需安装 mutagen：通过 Python harness 注入假 mutagen 模块，让 save() 精确抛 ENOSPC，
 * 验证 scripts/write_tags.py 的原子写包装（临时副本 + os.replace）在失败时：
 *   - 返回 success:false 且错误可读；
 *   - 原音频文件 SHA256 逐字节不变；
 *   - 无 .tagtmp-* 残留。
 * 另设成功对照，验证正常路径确实完成标签落盘并清理临时文件。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'write_tags.py');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const HARNESS = `
import sys, os, json, types, importlib.util

class FakeID3(dict):
    def __init__(self, filepath=None):
        super().__init__()
        self._path = filepath
    def save(self, *args, **kwargs):
        if os.environ.get('FAIL_SAVE') == '1':
            raise OSError('ENOSPC: fake disk full during ID3 save')
        with open(self._path, 'ab') as f:
            f.write(b'ID3-TAGGED')

def mod(name, **attrs):
    m = types.ModuleType(name)
    for k, v in attrs.items(): setattr(m, k, v)
    sys.modules[name] = m
    return m

tag_cls = lambda *a, **kw: b'tag'
mod('mutagen', File=lambda p, **kw: FakeID3(p))
mod('mutagen.id3', ID3=FakeID3, APIC=tag_cls, USLT=tag_cls,
    TIT2=tag_cls, TPE1=tag_cls, TALB=tag_cls, TDRC=tag_cls, TCON=tag_cls)
mod('mutagen.flac', FLAC=object, Picture=tag_cls)
mod('mutagen.mp4', MP4=object, MP4Cover=tag_cls)

spec = importlib.util.spec_from_file_location('wt', sys.argv[1])
wt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wt)
print(json.dumps(wt.write_tags(sys.argv[2], json.loads(sys.argv[3])), ensure_ascii=False))
`;

function runHarness(file, meta, failSave) {
  const r = spawnSync('python', ['-c', HARNESS, SCRIPT, file, JSON.stringify(meta)], {
    encoding: 'utf8',
    env: { ...process.env, FAIL_SAVE: failSave ? '1' : '0' },
    timeout: 30000,
  });
  assert.equal(r.status, 0, `harness 未正常退出：${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
}

test('ID3 故障注入 ENOSPC：原音频文件哈希未变 / 无 .tagtmp 残留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id3-fault-'));
  try {
    const file = path.join(dir, 'track.mp3');
    const original = Buffer.from('ID3-FAKE-AUDIO-BYTES-0123456789');
    fs.writeFileSync(file, original);
    const before = sha256(original);

    const result = runHarness(file, { title: '晴天', artist: '周杰伦' }, true);
    assert.equal(result.success, false);
    assert.match(String(result.error), /ENOSPC/);
    assert.equal(sha256(fs.readFileSync(file)), before, '原文件哈希未变 / 成功回滚');
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.tagtmp-')).length, 0, '无孤儿临时文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ID3 成功对照：标签写入生效且清理临时文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id3-ok-'));
  try {
    const file = path.join(dir, 'track.mp3');
    const original = Buffer.from('ID3-FAKE-AUDIO-BYTES-0123456789');
    fs.writeFileSync(file, original);
    const result = runHarness(file, { title: '晴天', artist: '周杰伦' }, false);
    assert.equal(result.success, true);
    assert.equal(result.format, '.mp3');
    assert.ok(fs.readFileSync(file).includes(Buffer.from('ID3-TAGGED')), '成功路径应原子替换写入标签');
    assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.tagtmp-')).length, 0, '无孤儿临时文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
