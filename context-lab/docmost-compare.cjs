// Run from the Docmost checkout with node --import tsx context-lab/docmost-compare.cjs --live.
// No account, credentials, user inputs, stored responses, or redirects.
if (process.argv[2] !== "--live") {
  console.log("Offline. Pass --live to compare the listed public pages via keyless Scrape.");
  process.exit(0);
}
const { execFileSync } = require("node:child_process");
const dir =
  process.cwd() + "/apps/server/src/integrations/link-preview/link-preview.";
const { parseLinkPreview, decodeHtml, readBody } = require(dir + "utils.ts");
const {
  LINK_PREVIEW_USER_AGENT,
  LINK_PREVIEW_ACCEPT,
  LINK_PREVIEW_MAX_BYTES,
} = require(dir + "constants.ts");
const pages = [
  "https://docmost.com/",
  "https://docmost.com/docs/self-hosting/development",
  "https://example.com/",
  "https://en.wikipedia.org/wiki/Hypertext",
  "https://angular.dev/guide/components",
  "https://docs.flutter.dev/ui",
  "https://play.vuejs.org/",
];
function request(url, max, args) {
  const data = execFileSync(
    "curl",
    [
      "-q",
      "-sS",
      "--max-time",
      "15",
      "--max-filesize",
      String(max),
      ...args,
      "-w",
      "\n%{response_code}\n%{content_type}",
      url,
    ],
    { maxBuffer: max + 1024, stdio: ["ignore", "pipe", "ignore"] },
  );
  const last = data.lastIndexOf(10),
    prev = data.lastIndexOf(10, last - 1);
  const status = data.subarray(prev + 1, last).toString();
  if (status !== "200") throw Error(status);
  return {
    bytes: data.subarray(0, prev),
    type: data.subarray(last + 1).toString(),
  };
}
(async () => {
  for (const url of pages) {
    try {
      const raw = request(url, LINK_PREVIEW_MAX_BYTES, [
        "-A",
        LINK_PREVIEW_USER_AGENT,
        "-H",
        "accept: " + LINK_PREVIEW_ACCEPT,
        "-H",
        "accept-language: en",
      ]);
      if (!raw.type.includes("html")) throw Error();
      const bytes = await readBody(
        new Blob([raw.bytes]).stream(),
        LINK_PREVIEW_MAX_BYTES,
        true,
      );
      const native = parseLinkPreview(decodeHtml(bytes, raw.type), url);
      const r = request(
        "https://api.context.dev/v1/web/scrape",
        2 * LINK_PREVIEW_MAX_BYTES,
        [
          "-H",
          "Content-Type: application/json",
          "-d",
          JSON.stringify({ url, formats: { html: true } }),
        ],
      );
      const body = JSON.parse(r.bytes);
      if (
        !r.type.includes("json") ||
        typeof body.html?.data !== "string" ||
        new URL(body.url).href !== url ||
        Buffer.byteLength(body.html.data) > LINK_PREVIEW_MAX_BYTES
      )
        throw Error();
      const rendered = parseLinkPreview(body.html.data, url);
      const titleMatch = !!native.title && native.title === rendered.title;
      console.log({
        url,
        titleMatch,
        native: native.description?.length || 0,
        rendered: rendered.description?.length || 0,
        equal: native.description === rendered.description,
      });
    } catch (error) {
      console.log({ url, status: "unverified" });
      if (error.message === "429") break;
    }
  }
})();
