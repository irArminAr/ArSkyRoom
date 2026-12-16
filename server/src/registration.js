export function normalizeUsername(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase('en-US');
}

export function createRegistrationQueue() {
  let tail = Promise.resolve();
  return function runExclusive(task) {
    const result = tail.then(task, task);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };
}
