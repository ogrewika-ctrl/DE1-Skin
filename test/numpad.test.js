import test from 'node:test';
import assert from 'node:assert/strict';
import { press } from '../js/numpad.js';

const run = (start, keys, opts = {}) => keys.reduce((s, k) => press(s, k, opts), { text: start, fresh: true }).text;

test('the first digit replaces the value that was shown, later digits append', () => {
  assert.equal(run('18.0', ['1', '7', '.', '3']), '17.3');
  assert.equal(run('18.0', ['0', '5']), '5', 'no leading zero');
  assert.equal(run('18.0', ['.', '5']), '0.5');
});

test('only one decimal point, and none when decimals are off', () => {
  assert.equal(run('1', ['2', '.', '5', '.', '1']), '2.51');
  assert.equal(run('10', ['5', '.', '5'], { decimal: false }), '55');
});

test('backspace removes one character, also from the value that was shown', () => {
  assert.equal(run('18.0', ['back']), '18.');
  assert.equal(run('18.0', ['back', 'back', '7']), '187');
  assert.equal(run('5', ['back', 'back']), '');
});

test('plus and minus move by the step from the value as it is, never below zero', () => {
  assert.equal(run('1.8', ['+'], { step: 0.5 }), '2.3');
  assert.equal(run('18.0', ['-', '-'], { step: 0.1 }), '17.8');
  assert.equal(run('0.2', ['-'], { step: 0.5 }), '0.0');
  assert.equal(run('', ['+'], { step: 1 }), '1');
  assert.equal(run('2.3', ['+', '4']), '4', 'typing after a step starts over');
});

test('the value cannot grow without end', () => {
  assert.equal(run('', '1234567890'.split('')).length, 8);
});
