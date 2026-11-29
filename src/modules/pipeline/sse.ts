/**
 * 增量 SSE 解析：按字节 chunk 读取并累积 UTF-8 解码结果，因此
 * 多字节字符、JSON、data 行与事件边界可以在任意位置被切断。
 * 兼容 CRLF、空行分帧、`:` 注释/keep-alive、多行 data 与 `data: [DONE]`。
 */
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
  const pending: string[] = [];

  const pushLine = (line: string) => {
    if (line === "") {
      if (dataLines.length) {
        pending.push(dataLines.join("\n"));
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
      while (pending.length) {
        const event = pending.shift() as string;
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
      pending.push(dataLines.join("\n"));
      dataLines = [];
    }
    while (pending.length) {
      const event = pending.shift() as string;
      yield event;
      if (event.trim() === "[DONE]") {
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
