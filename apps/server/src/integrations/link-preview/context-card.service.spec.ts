import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA, HEADERS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { fetch } from 'undici';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { REQUIRE_SESSION_AUTH_KEY } from '../../common/decorators/require-session-auth.decorator';
import { UserThrottlerGuard } from '../throttle/user-throttler.guard';
import { EnvironmentService } from '../environment/environment.service';
import { ContextCardController } from './context-card.controller';
import { ContextCardService, openingDescription } from './context-card.service';
import { LINK_PREVIEW_MAX_BYTES } from './link-preview.constants';

jest.mock('undici', () => ({ fetch: jest.fn() }));

const url = 'https://example.org/guide/';
const title = 'Guide to editing';
const heading = 'Guide';
const description =
  'Guide explains how to save changes to a shared document. It also describes when updates become visible.';
const markdown = '# Guide\n\nGet started\n\n' + description + '\n\n## More';
const user = { id: 'user-id', workspaceId: 'private-workspace' } as any;
const dto = { pageId: 'private-page', url, title, confirmed: true };
const key = 'test-only-key';
const config = {
  CONTEXT_DEV_API_KEY: key,
  CONTEXT_DEV_PREVIEW_PAGES: JSON.stringify([{ url, title, heading }]),
};
const response = {
  url,
  markdown: { requested: true, success: true, data: markdown },
};

function build(env = config) {
  const page = {
    workspaceId: user.workspaceId,
    content: {
      type: 'doc',
      content: [{ type: 'linkCard', attrs: { url, title } }],
    },
  };
  const findById = jest.fn().mockResolvedValue(page);
  const validateCanEdit = jest.fn().mockResolvedValue({});
  const validate = jest.fn().mockResolvedValue({});
  const release = jest.fn().mockResolvedValue(undefined);
  const lease = jest.fn().mockResolvedValue({ release, dispatcher: {} });
  const quota = jest.fn().mockResolvedValue(1);
  const service = new ContextCardService(
    new EnvironmentService(new ConfigService(env)),
    { findById } as any,
    { validateCanEdit } as any,
    { validate } as any,
    { lease } as any,
    { getOrThrow: () => ({ eval: quota }) } as any,
  );
  return {
    service,
    findById,
    page,
    validateCanEdit,
    validate,
    lease,
    release,
    quota,
  };
}

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  });
const request = fetch as unknown as jest.Mock;
beforeEach(() =>
  request.mockReset().mockImplementation(async () => reply(response)),
);

it('requires a session and user throttle and prevents response caching', () => {
  const route = ContextCardController.prototype.suggest;
  expect(Reflect.getMetadata(GUARDS_METADATA, route)).toEqual([
    JwtAuthGuard,
    UserThrottlerGuard,
  ]);
  expect(Reflect.getMetadata(REQUIRE_SESSION_AUTH_KEY, route)).toBe(true);
  expect(Reflect.getMetadata(HEADERS_METADATA, route)).toContainEqual({
    name: 'Cache-Control',
    value: 'private, no-store',
  });
});

it('sends only the approved URL and fixed parameters, then checks edit access again', async () => {
  const { service, validate, validateCanEdit, quota, lease, release } = build();
  expect(await service.suggest(user, dto)).toEqual({ description });
  expect(validateCanEdit).toHaveBeenCalledTimes(2);
  expect(validate).toHaveBeenCalledWith(url, { publicOnly: true });
  expect(lease).toHaveBeenCalledWith(
    'https://api.context.dev/v1/web/scrape',
    undefined,
    { publicOnly: true, viaProxy: true },
  );
  expect(quota).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  const [target, options] = request.mock.calls[0];
  expect(target).toBe('https://api.context.dev/v1/web/scrape');
  expect(options.redirect).toBe('error');
  expect(options.headers.Authorization).toBe('Bearer ' + key);
  expect(JSON.parse(options.body)).toEqual({
    url,
    formats: { markdown: true },
    sharedParams: { mainContentOnly: true },
    maxAgeMs: 0,
  });
  expect(release).toHaveBeenCalledTimes(1);
});

it.each([
  { CONTEXT_DEV_API_KEY: '' },
  { CLOUD: 'true' },
  { DISABLE_LINK_PREVIEWS: 'true' },
  { CONTEXT_DEV_PREVIEW_PAGES: '[]' },
  { CONTEXT_DEV_PREVIEW_PAGES: 'bad' },
  {
    CONTEXT_DEV_PREVIEW_PAGES: JSON.stringify([
      { url, title, heading },
      { url, title, heading },
    ]),
  },
])('requires unambiguous self-hosted configuration %#', async (change) => {
  expect(
    await build({ ...config, ...change }).service.suggest(user, dto),
  ).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { url: url + '?q=1' },
  { url: url + '#section' },
  { url: 'https://foo:pass@example.org/' },
  { url: 'https://127.0.0.1/' },
  { url: 'http://example.org/' },
  { url: url + 'unknown' },
  { title: 'Changed' },
  { confirmed: false },
])('requires exact consent and a matching URL and title %#', async (change) => {
  const { service, validate } = build();
  expect(await service.suggest(user, { ...dto, ...change })).toBeNull();
  expect(validate).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { workspaceId: 'other' },
  { deletedAt: new Date() },
  { isLocked: true },
  { content: null },
  {
    content: {
      type: 'linkCard',
      attrs: { url, title, description: 'A collaborator edited this.' },
    },
  },
  { content: { type: 'linkMention', attrs: { url, title } } },
])('requires the saved card to be eligible %#', async (change) => {
  const { service, page, findById } = build();
  findById.mockResolvedValue({ ...page, ...change });
  expect(await service.suggest(user, dto)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('denies a reader before looking up the URL', async () => {
  const { service, validateCanEdit, validate } = build();
  validateCanEdit.mockRejectedValue(new ForbiddenException());
  await expect(service.suggest(user, dto)).rejects.toThrow(ForbiddenException);
  expect(validate).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it('discards a reply if the saved card was removed', async () => {
  const { service, findById, page } = build();
  findById.mockResolvedValueOnce(page).mockResolvedValue(null);
  expect(await service.suggest(user, dto)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not send when DNS, the quota or Redis refuses the request', async () => {
  const { service, validate, quota } = build();
  validate.mockRejectedValueOnce(Error('blocked'));
  quota.mockResolvedValueOnce(21).mockRejectedValueOnce(Error('unavailable'));
  for (let i = 0; i < 3; i++)
    expect(await service.suggest(user, dto)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { url: url + 'changed' },
  { isPartial: true },
  { isTruncated: true },
  { error: 'bad' },
  { markdown: { ...response.markdown, success: false } },
  { markdown: { ...response.markdown, isTruncated: true } },
  { markdown: { ...response.markdown, data: markdown + '\n' + key } },
  {
    markdown: {
      ...response.markdown,
      data: markdown.replace('# Guide', '# Other'),
    },
  },
])('drops incomplete or ambiguous responses %#', async (change) => {
  const { service, release } = build();
  request.mockResolvedValueOnce(reply({ ...response, ...change }));
  expect(await service.suggest(user, dto)).toBeNull();
  expect(release).toHaveBeenCalledTimes(1);
});

it('releases resources on transport errors, oversized streams and rejected status', async () => {
  const { service, release } = build();
  request
    .mockRejectedValueOnce(Error(key))
    .mockResolvedValueOnce(
      reply({ ...response, padding: ' '.repeat(LINK_PREVIEW_MAX_BYTES) }),
    )
    .mockResolvedValueOnce(new Response(key, { status: 429 }));
  for (let i = 0; i < 3; i++)
    expect(await service.suggest(user, dto)).toBeNull();
  expect(release).toHaveBeenCalledTimes(3);
});

it.each(['[1]', '<p>', '\u202e', '[link](https://example.org/)', '…'])(
  'refuses ambiguous lead text %s',
  (value) => {
    expect(
      openingDescription(markdown.replace('changes', value), heading),
    ).toBeNull();
  },
);

it.each([
  'https://127.0.0.1/',
  'https://office.internal/',
  url + '?private=1',
  url + '#view',
  url + '../other',
  url + '/ambiguous',
  'https://example.org/login',
  'https://team:pass@example.org/',
  'https://example.org:8080/',
])(
  'rejects ambiguous or unsafe targets even if configured %#',
  async (candidate) => {
    const { service, validate } = build({
      ...config,
      CONTEXT_DEV_PREVIEW_PAGES: JSON.stringify([
        { url: candidate, title, heading },
      ]),
    });
    expect(await service.suggest(user, { ...dto, url: candidate })).toBeNull();
    expect(validate).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  },
);

it('refuses the suggestion when edit permission was revoked during the lookup', async () => {
  const { service, validateCanEdit } = build();
  validateCanEdit
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new ForbiddenException());
  await expect(service.suggest(user, dto)).rejects.toThrow(ForbiddenException);
  expect(request).toHaveBeenCalledTimes(1);
});

it('drops a late connection lease before sending and releases it', async () => {
  const { service, lease, release } = build();
  const controller = new AbortController();
  const timeout = jest
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValue(controller.signal);
  try {
    lease.mockImplementationOnce(async () => {
      controller.abort();
      return { dispatcher: {}, release };
    });
    expect(await service.suggest(user, dto)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    timeout.mockRestore();
  }
});
