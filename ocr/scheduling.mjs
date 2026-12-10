// Candidates are in durable arrival order. Favor owners with fewer running jobs,
// then the owner who was served least recently. Within an owner, keep FIFO.
export function nextDocument(candidates, runningOwners, lastServed) {
  const activeCounts = new Map();
  for (const owner of runningOwners) {
    activeCounts.set(owner, (activeCounts.get(owner) ?? 0) + 1);
  }
  let next;
  for (const candidate of candidates) {
    if (!next) {
      next = candidate;
      continue;
    }
    const owner = candidate.owner_id;
    const current = next.owner_id;
    const activeDifference = (activeCounts.get(owner) ?? 0) - (activeCounts.get(current) ?? 0);
    if (activeDifference < 0 || (activeDifference === 0 &&
        (lastServed.get(owner) ?? 0) < (lastServed.get(current) ?? 0))) {
      next = candidate;
    }
  }
  return next;
}
