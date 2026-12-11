// Consume field crops as they are produced, using one ordered OCR worker.
export function serialConsumer(consume){
  let tail=Promise.resolve(),failure;
  return {
    push(value){tail=tail.then(async()=>{if(failure)return;try{await consume(value);}catch(e){failure=e;}});},
    async drain(){await tail;if(failure)throw failure;}
  };
}

// Start a bounded number of crop producers as pages become ready. Model crops
// are dispatched directly by readPage; only Tesseract readings are ordered here.
export async function streamReadyFieldPages(createPages, parallelism, readPage, emit) {
  if (!Number.isInteger(parallelism) || parallelism < 1) throw Error('Invalid crop parallelism');
  const abort = new AbortController(), active = new Set(), slots = [];
  let nextOutput = 0;
  function flush() {
    while (nextOutput < slots.length) {
      const slot = slots[nextOutput];
      for (const reading of slot.readings) emit(reading);
      slot.readings.length = 0;
      if (!slot.complete) break;
      nextOutput++;
    }
  }
  try {
    for await (const fields of createPages(abort.signal)) {
      abort.signal.throwIfAborted();
      if (!fields.length) continue;
      while (active.size >= parallelism) {
        await Promise.race(active);
        abort.signal.throwIfAborted();
      }
      const slot = {readings:[], complete:false};
      slots.push(slot);
      const task = Promise.resolve().then(() => readPage(fields, reading => {
        slot.readings.push(reading);
        flush();
      }, abort.signal)).then(() => {slot.complete = true; flush();})
        .catch(error => abort.abort(error));
      active.add(task);
      void task.then(() => active.delete(task));
    }
    await Promise.all(active);
    abort.signal.throwIfAborted();
  } catch (error) {
    abort.abort(error);
    await Promise.all(active);
    throw error;
  }
}

// Keep Tesseract's input order while neighboring pages produce crops concurrently.
export async function streamFieldPages(pages, parallelism, readPage, emit) {
  const abort = new AbortController();
  const buffered = pages.map(() => []);
  const complete = pages.map(() => false);
  let nextPage = 0;
  let nextOutput = 0;

  function flush() {
    while (nextOutput < pages.length) {
      for (const reading of buffered[nextOutput]) emit(reading);
      buffered[nextOutput].length = 0;
      if (!complete[nextOutput]) break;
      nextOutput++;
    }
  }

  async function lane() {
    try {
      while (nextPage < pages.length && !abort.signal.aborted) {
        const index = nextPage++;
        await readPage(pages[index], reading => {
          if (index === nextOutput) emit(reading);
          else buffered[index].push(reading);
        }, abort.signal);
        complete[index] = true;
        flush();
      }
    } catch (error) {
      abort.abort(error);
      throw error;
    }
  }

  await Promise.allSettled(Array.from({length:Math.min(parallelism, pages.length)}, lane));
  abort.signal.throwIfAborted();
}
