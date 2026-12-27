// From apps/server: node ../../context-lab/docmost-http.cjs
const assert = require("node:assert/strict");
const load = require("node:module").createRequire(
  process.cwd() + "/package.json",
);
load("ts-node/register/transpile-only");
load("tsconfig-paths/register");
const { Test } = load("@nestjs/testing");
const { FastifyAdapter } = load("@nestjs/platform-fastify");
const { Reflector } = load("@nestjs/core");
const { ValidationPipe } = load("@nestjs/common");
const { LinkPreviewService } = load(
  "./src/integrations/link-preview/link-preview.service.ts",
);
const { LinkPreviewController } = load(
  "./src/integrations/link-preview/link-preview.controller.ts",
);
const { JwtAuthGuard } = load("./src/common/guards/jwt-auth.guard.ts");
const { UserThrottlerGuard } = load(
  "./src/integrations/throttle/user-throttler.guard.ts",
);
const { TransformHttpResponseInterceptor } = load(
  "./src/common/interceptors/http-response.interceptor.ts",
);

(async () => {
  const target = "https://example.com/";
  const cache = new Map(),
    requests = [];
  let disabled = false;
  const service = new LinkPreviewService(
    { lease: async () => ({ dispatcher: {}, release: async () => {} }) },
    { isCloud: () => false, isDisableLinkPreviews: () => disabled },
    {
      getOrThrow: () => ({
        get: (key) => cache.get(key) ?? null,
        set: (key, val) => cache.set(key, val),
      }),
    },
    async (url) => {
      requests.push(url);
      const summary =
        requests.length === 1
          ? ""
          : '<meta name="description" content="Latest">';
      return new Response(
        "<html><head><title>Guide</title>" + summary + "</head></html>",
        { headers: { "content-type": "text/html" } },
      );
    },
  );
  service.resolver = {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => [],
  };
  const module = await Test.createTestingModule({
    controllers: [LinkPreviewController],
    providers: [{ provide: LinkPreviewService, useValue: service }],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(UserThrottlerGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = module.createNestApplication(new FastifyAdapter());
  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      stopAtFirstError: true,
      transform: true,
    }),
  );
  app.useGlobalInterceptors(
    new TransformHttpResponseInterceptor(app.get(Reflector)),
  );
  try {
    await app.init();
    async function preview(payload, expected = 200) {
      const res = await app.inject({
        method: "POST",
        url: "/api/links/preview",
        payload,
      });
      assert.equal(res.statusCode, expected);
      return res.json().data;
    }
    const first = await preview({ url: target });
    assert.equal(first.title, "Guide");
    assert.equal(first.description, undefined);
    assert.deepEqual(await preview({ url: target }), first);
    assert.deepEqual(requests, [target]);
    await preview({ url: "bad url" }, 400);
    assert.equal(
      (await preview({ url: target, refresh: true })).description,
      "Latest",
    );
    disabled = true;
    assert.equal(await preview({ url: target, refresh: true }), null);
    assert.deepEqual(requests, [target, target]);
    console.log("PASS — five Fastify requests, two simulated outbound reads");
  } finally {
    await app.close();
  }
})();
