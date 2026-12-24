import test from 'node:test';
import assert from 'node:assert/strict';
import { twins } from '../js/profile-list.js';

const step = (over = {}) => ({ name: 's', pump: 'pressure', transition: 'fast', pressure: 9, seconds: 20, volume: 0, temperature: 90, sensor: 'coffee', ...over });
const entry = (id, title, steps = [step({ seconds: id.length + title.length })], more = {}) => ({ id, title, profile: { title, steps, ...more } });

test('profiles that brew the same are twins, whatever their names and goal weight', () => {
  const found = twins([
    entry('a', 'Best overall', [step()], { target_weight: 36 }),
    entry('b', 'B. Pressure / My favourite', [step({ name: 'other', pressure: '9.0' })], { target_weight: 40 }),
    entry('c', 'Something else', [step({ pressure: 6 })]),
  ]);
  assert.deepEqual([...found.keys()], ['a', 'b']);
  assert.deepEqual(found.get('b'), { group: 0, others: ['a'], why: 'steps' });
});
test('the same name under a heading of one\'s own counts too', () => {
  const found = twins([entry('a', 'Two spring lever'), entry('b', 'C. Lever / two spring  Lever')]);
  assert.deepEqual(found.get('a'), { group: 0, others: ['b'], why: 'name' });
});
test('a different exit or limiter is a different profile', () => {
  assert.equal(twins([
    entry('a', 'One long name', [step({ exit: { type: 'pressure', condition: 'over', value: 4 } })]),
    entry('b', 'Two long name', [step({ exit: { type: 'pressure', condition: 'over', value: 3 } })]),
    entry('c', 'Three long name', [step({ limiter: { value: 3.5, range: 1 } })]),
  ]).size, 0);
});
test('a general last word is no sign of a twin, nor are profiles without steps', () => {
  assert.equal(twins([entry('a', 'A-Flow / default'), entry('b', 'D-Flow / default!'), entry('c', 'Default')]).size, 0);
  assert.equal(twins([entry('a', 'Empty one'), entry('b', 'Empty two')].map((e) => ({ ...e, profile: { steps: [] } }))).size, 0);
  assert.equal(twins([]).size, 0);
});
