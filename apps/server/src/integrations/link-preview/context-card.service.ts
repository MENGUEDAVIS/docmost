import { Injectable } from '@nestjs/common';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { fetch } from 'undici';
import type { JSONContent } from '@tiptap/core';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import type { User } from '@docmost/db/types/entity.types';
import { PageAccessService } from '../../core/page/page-access/page-access.service';
import { EnvironmentService } from '../environment/environment.service';
import { OutboundAgentFactory } from '../outbound/outbound-agent.factory';
import { OutboundUrlGuard } from '../outbound/outbound-url.guard';
import type { ContextCardDto } from './context-card.controller';
import {
  LINK_PREVIEW_DESCRIPTION_MAX_LENGTH,
  LINK_PREVIEW_MAX_BYTES,
} from './link-preview.constants';
import { isSignInUrl, readBody } from './link-preview.utils';

const endpoint = 'https://api.context.dev/v1/web/scrape';
const publicPage =
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/[a-zA-Z0-9_./~-]*$/;
const attempts = `
  local n = redis.call('INCR', KEYS[1])
  if n == 1 then redis.call('EXPIRE', KEYS[1], 86400) end
  return n
`;

function hasCard(root: JSONContent, dto: ContextCardDto) {
  // Only inspect saved link cards. Never send page data to the provider.
  const todo = [root];
  let count = 0;
  while (todo.length && ++count <= 50000) {
    const node = todo.pop();
    if (
      node?.type === 'linkCard' &&
      node.attrs?.url === dto.url &&
      node.attrs.title === dto.title &&
      !node.attrs.description
    )
      return true;
    if (Array.isArray(node?.content)) {
      if (node.content.length + todo.length > 50000) return false;
      for (const child of node.content) todo.push(child);
    }
  }
  return false;
}

// Restrict suggestions to an intact opening paragraph under the expected H1.
// Never render Markdown, follow links, cut a paragraph or skip a doubtful lead.
export function openingDescription(markdown: string, heading: string) {
  const [first, intro, next] = markdown.split(/\r?\n[ \t]*\r?\n/u, 3);
  if (first !== '# ' + heading || !intro) return null;
  const tagline =
    /^[\p{L}][\p{L} ]{1,37}$/u.test(intro) && !intro.startsWith(heading);
  const text = tagline ? next : intro;
  if (
    !text ||
    text.length < 40 ||
    text.length > LINK_PREVIEW_DESCRIPTION_MAX_LENGTH ||
    !text.startsWith(heading + ' ') ||
    !/[\p{L}\p{N}][.!?]$/u.test(text) ||
    /[<>\[\]*_`#|{}\\\p{Cc}\p{Cf}]|\.\.\.|…|https?:|\bwww\.|\(\d+\)|[¹²³⁰⁴-⁹]/iu.test(
      text,
    )
  )
    return null;
  return text;
}

@Injectable()
export class ContextCardService {
  constructor(
    private readonly env: EnvironmentService,
    private readonly pages: PageRepo,
    private readonly access: PageAccessService,
    private readonly guard: OutboundUrlGuard,
    private readonly agents: OutboundAgentFactory,
    private readonly redis: RedisService,
  ) {}

  private async canSuggest(user: User, dto: ContextCardDto) {
    const page = await this.pages.findById(dto.pageId, {
      includeContent: true,
    });
    if (
      !page ||
      page.workspaceId !== user.workspaceId ||
      page.deletedAt ||
      page.isLocked
    )
      return false;
    await this.access.validateCanEdit(page, user);
    return hasCard(page.content as JSONContent, dto);
  }

  async suggest(
    user: User,
    dto: ContextCardDto,
  ): Promise<{ description: string } | null> {
    const config = this.env.getContextPreviewConfig();
    if (
      !config ||
      dto.confirmed !== true ||
      !publicPage.test(dto.url) ||
      !dto.title?.trim()
    )
      return null;
    const matches = config.entries.filter((entry) => entry?.url === dto.url);
    const entry = matches[0];
    if (
      matches.length !== 1 ||
      entry.title !== dto.title ||
      entry.heading !== entry.heading.trim()
    )
      return null;

    const url = entry.url as string;
    const target = new URL(url);
    if (
      target.href !== url ||
      target.hostname === new URL(this.env.getAppUrl()).hostname ||
      target.hostname.length > 253 ||
      /\.(localhost|local|internal|onion|test|invalid|home|lan)$/.test(
        target.hostname,
      ) ||
      target.pathname.includes('//') ||
      isSignInUrl(url) ||
      !(await this.canSuggest(user, dto))
    )
      return null;

    let description: string | null;
    try {
      const deadline = AbortSignal.timeout(20000);
      await this.guard.validate(url, { publicOnly: true });
      deadline.throwIfAborted();
      // Installation-wide, shared across workers. Count attempts, including failures.
      const used = await this.redis
        .getOrThrow()
        .eval(attempts, 1, 'context-card:attempts');
      if (typeof used !== 'number' || used < 1 || used > 20) return null;
      deadline.throwIfAborted();
      description = await this.lookup(url, entry.heading, config.key, deadline);
      deadline.throwIfAborted();
    } catch {
      // Request headers, provider errors and URLs must never reach logs or clients.
      return null;
    }
    if (!description || !(await this.canSuggest(user, dto))) return null;
    return { description };
  }

  private async lookup(
    url: string,
    heading: string,
    key: string,
    signal: AbortSignal,
  ) {
    const lease = await this.agents.lease(endpoint, undefined, {
      publicOnly: true,
      viaProxy: true,
    });
    try {
      signal.throwIfAborted();
      const response = await fetch(endpoint, {
        method: 'POST',
        dispatcher: lease.dispatcher,
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json',
          'Accept-Encoding': 'identity',
        },
        body: JSON.stringify({
          url,
          formats: { markdown: true },
          sharedParams: { mainContentOnly: true },
          maxAgeMs: 0,
        }),
      });
      if (
        response.status !== 200 ||
        !/^application\/json(?:\s*;|$)/i.test(
          response.headers.get('content-type') ?? '',
        ) ||
        (response.headers.get('content-encoding') ?? 'identity') !==
          'identity' ||
        Number(response.headers.get('content-length')) > LINK_PREVIEW_MAX_BYTES
      ) {
        await response.body?.cancel();
        return null;
      }
      const bytes = await readBody(
        response.body as ReadableStream<Uint8Array>,
        LINK_PREVIEW_MAX_BYTES + 1,
        false,
      );
      if (bytes.length > LINK_PREVIEW_MAX_BYTES) return null;
      const result = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      );
      const md = result?.markdown;
      if (
        result?.url !== url ||
        result.error ||
        (result.success !== undefined && result.success !== true) ||
        md?.requested !== true ||
        md.success !== true ||
        md.error ||
        [result, md].some(
          (value) =>
            (value.isPartial !== undefined && value.isPartial !== false) ||
            (value.isTruncated !== undefined && value.isTruncated !== false),
        ) ||
        typeof md.data !== 'string' ||
        md.data.includes(key)
      )
        return null;
      return openingDescription(md.data, heading);
    } finally {
      await lease.release();
    }
  }
}
