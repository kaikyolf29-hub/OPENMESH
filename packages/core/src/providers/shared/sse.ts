export interface SseEvent {
  event?: string;
  data: string;
}

/**
 * Parses a Server-Sent Events byte stream (https://html.spec.whatwg.org/multipage/server-sent-events.html)
 * into events. Handles CRLF, multi-line `data:` fields, comments and chunks split anywhere.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let event: string | undefined;
  let data: string[] = [];

  const flush = (): SseEvent | undefined => {
    if (data.length === 0) {
      event = undefined;
      return undefined;
    }
    const out: SseEvent = { data: data.join("\n") };
    if (event !== undefined) out.event = event;
    event = undefined;
    data = [];
    return out;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline = buffer.search(/\r\n|\r|\n/);
      while (newline >= 0) {
        // A lone CR at the end may be the first half of a CRLF split across chunks.
        if (!done && newline === buffer.length - 1 && buffer[newline] === "\r") break;
        const line = buffer.slice(0, newline);
        const sepLength = buffer.startsWith("\r\n", newline) ? 2 : 1;
        buffer = buffer.slice(newline + sepLength);
        if (line === "") {
          const ev = flush();
          if (ev) yield ev;
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon >= 0 ? line.slice(0, colon) : line;
          let value = colon >= 0 ? line.slice(colon + 1) : "";
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "data") data.push(value);
          else if (field === "event") event = value;
        }
        newline = buffer.search(/\r\n|\r|\n/);
      }
      if (done) break;
    }
    if (buffer !== "") {
      if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
    }
    const last = flush();
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}
