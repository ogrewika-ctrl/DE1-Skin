// Which profiles of the list overlap: they brew the same, or carry the same name.
// Decaid itself keeps two profiles as soon as anything differs, for example only the goal weight.

const num = (v) => Math.round((Number(v) || 0) * 100) / 100;
const pair = (o, ...keys) => (o && num(o.value) > 0 ? keys.map((k) => (typeof o[k] === 'string' && Number.isNaN(Number(o[k])) ? o[k] : num(o[k]))) : 0);
const stepsKey = (profile) => (profile?.steps?.length ? JSON.stringify(profile.steps.map((s) => [
  s.pump, s.transition, s.sensor, num(s.pump === 'flow' ? s.flow : s.pressure), num(s.seconds), num(s.volume), num(s.weight), num(s.temperature),
  pair(s.exit, 'type', 'condition', 'value'), pair(s.limiter, 'value', 'range'),
])) : null);

// "C. Lever / Two spring lever" is the owner's heading and the profile's own name; the name is what is compared.
// A short or general last word ("D-Flow / default") says too little.
const nameKey = (title) => {
  const name = String(title ?? '').split('/').at(-1).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return name.length >= 9 ? name : null;
};

// Map of id -> { group, others, why }: why is 'steps' when one of the others brews the same, otherwise 'name'.
export function twins(profiles) {
  const steps = new Map(), names = new Map();
  const put = (map, key, id) => { if (key) map.set(key, [...(map.get(key) ?? []), id]); };
  for (const p of profiles) if (p.profile?.steps?.length) { put(steps, stepsKey(p.profile), p.id); put(names, nameKey(p.title), p.id); }
  const links = new Map();
  for (const [map, why] of [[steps, 'steps'], [names, 'name']]) {
    for (const ids of map.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) {
        const own = links.get(id) ?? { others: new Set(), why };
        for (const other of ids) if (other !== id) own.others.add(other);
        links.set(id, own);
      }
    }
  }
  // everything linked, directly or through another one, stands together
  const group = new Map();
  let next = 0;
  for (const { id } of profiles) {
    if (!links.has(id) || group.has(id)) continue;
    const todo = [id];
    while (todo.length) {
      const at = todo.pop();
      if (group.has(at)) continue;
      group.set(at, next);
      todo.push(...links.get(at).others);
    }
    next++;
  }
  return new Map(profiles.filter((p) => links.has(p.id)).map((p) => [p.id, { group: group.get(p.id), others: [...links.get(p.id).others], why: links.get(p.id).why }]));
}
