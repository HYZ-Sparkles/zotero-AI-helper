interface ByteReader {
  read(): Promise<{ value: Uint8Array | undefined; done: boolean }>;
  cancel(reason?: unknown): Promise<void>;
}

export async function* readSSEEvents(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = stream.getReader() as unknown as ByteReader;
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];
  const buffered: string[] = [];

  const pushLine = (line: string) => {
    if (line === "") {
      if (dataLines.length) {
        buffered.push(dataLines.join("\n"));
        dataLines = [];
      }
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const match = /^data:(.*)$/.exec(line);
    if (!match) {
      return;
    }
    dataLines.push(match[1].replace(/^ /, ""));
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        pushLine(buffer.slice(0, index).replace(/\r$/, ""));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
      while (buffered.length) {
        const event = buffered.shift() as string;
        yield event;
        if (event.trim() === "[DONE]") {
          return;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      pushLine(buffer.replace(/\r$/, ""));
      buffer = "";
    }
    if (dataLines.length) {
      buffered.push(dataLines.join("\n"));
      dataLines = [];
    }
    while (buffered.length) {
      const event = buffered.shift() as string;
      yield event;
      if (event.trim() === "[DONE]") {
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
