export function hydrateStoreState(target, persisted) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new TypeError('Store target must be an object.');
  }
  if (!persisted || typeof persisted !== 'object' || Array.isArray(persisted)) {
    throw new TypeError('Persisted store must be an object.');
  }

  // Feature modules may keep a reference to this object; never replace it during hydration.
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, persisted);
  return target;
}
