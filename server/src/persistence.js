export function createSerialWriteQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    // A previous rejected write must not poison the queue permanently.
    const result = tail.catch(() => undefined).then(task);
    tail = result;
    return result;
  };
}
