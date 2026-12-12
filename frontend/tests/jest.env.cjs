const { TestEnvironment } = require('jest-environment-jsdom');

/**
 * Extends jest-environment-jsdom with Node 22 Web Fetch, Streams, Encoding, and BroadcastChannel
 * globals required by Mock Service Worker (MSW) v3 in JSDOM tests.
 */
class MswJsdomEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);

    this.global.fetch = fetch;
    this.global.Headers = Headers;
    this.global.Request = Request;
    this.global.Response = Response;
    this.global.FormData = FormData;
    this.global.TextEncoder = TextEncoder;
    this.global.TextDecoder = TextDecoder;
    this.global.ReadableStream = ReadableStream;
    this.global.WritableStream = WritableStream;
    this.global.TransformStream = TransformStream;
    this.global.BroadcastChannel = BroadcastChannel;
    this.global.structuredClone = structuredClone;
  }
}

module.exports = MswJsdomEnvironment;
