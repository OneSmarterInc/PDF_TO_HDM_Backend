// Consume field crops as they are produced, using one ordered OCR worker.
export function serialConsumer(consume){
  let tail=Promise.resolve(),failure;
  return {
    push(value){tail=tail.then(async()=>{if(failure)return;try{await consume(value);}catch(e){failure=e;}});},
    async drain(){await tail;if(failure)throw failure;}
  };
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
