// Simulated media backend for the package smoke test. Creates a single triangle, never an AI output.

import { once } from "node:events";
import { createServer } from "node:http";
export async function mediaFixture() {
  const vertices = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36, target: 34962 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
    ],
  });
  const text = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + vertices.length + text.length, 8);
  header.writeUInt32LE(text.length, 12);
  header.write("JSON", 16);
  const bin = Buffer.alloc(8);
  bin.writeUInt32LE(36);
  bin.write("BIN", 4);
  const output = Buffer.concat([header, text, bin, vertices]);
  const input = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const http = createServer(async (req, res) => {
    if (req.url === "/health") {
      res.end();
      return;
    }
    let data = "";
    for await (const part of req) data += part;
    if (
      req.url !== "/execute" ||
      req.headers.authorization ||
      JSON.parse(data).inputs[0] !== `data:image/png;base64,${input.toString("base64")}`
    ) {
      res.writeHead(400).end();
      return;
    }
    res.setHeader("content-type", "model/gltf-binary");
    res.end(output);
  }).listen(0, "127.0.0.1");
  await once(http, "listening");
  return {
    input,
    output,
    close: () => http.close(),
    config: {
      id: "local/triangle",
      name: "Test fixture",
      kind: "3d",
      device: "fixture",
      requiresImage: true,
      memoryMiB: 1,
      url: `http://127.0.0.1:${http.address().port}/execute`,
    },
  };
}
