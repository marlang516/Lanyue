/**
 * core/handoffSeal 单测：单源交接封印的开关。
 *
 * 纯状态，不需要 DOM。不变量：默认未封印；begin / end 成对；
 * 重复 begin 仍是封印中；未 begin 就 end 保持未封印（不能靠漏调用翻成 true）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { createHandoffSeal } = await import('../src/renderer/app/core/handoffSeal.ts');

test('默认未封印', () => {
  const seal = createHandoffSeal();
  assert.equal(seal.active, false);
});

test('begin：进入封印；重复 begin 仍是封印中', () => {
  const seal = createHandoffSeal();
  seal.begin();
  assert.equal(seal.active, true);
  seal.begin();
  assert.equal(seal.active, true);
});

test('end：收口后不再封印；未 begin 就 end 保持未封印', () => {
  const seal = createHandoffSeal();
  seal.end();
  assert.equal(seal.active, false);
  seal.begin();
  seal.end();
  assert.equal(seal.active, false);
  seal.end();
  assert.equal(seal.active, false);
});

test('begin / end 可以再次成对', () => {
  const seal = createHandoffSeal();
  seal.begin();
  seal.end();
  seal.begin();
  assert.equal(seal.active, true);
  seal.end();
  assert.equal(seal.active, false);
});
