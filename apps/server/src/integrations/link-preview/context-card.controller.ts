import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Equals, IsString, IsUUID, MaxLength } from 'class-validator';
import type { User } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { UserThrottlerGuard } from '../throttle/user-throttler.guard';
import {
  ALL_NAMED_THROTTLERS_SKIPPED,
  LINK_PREVIEW_THROTTLER,
} from '../throttle/throttler-names';
import {
  LINK_PREVIEW_URL_MAX_LENGTH,
  LINK_PREVIEW_TITLE_MAX_LENGTH,
} from './link-preview.constants';
import { ContextCardService } from './context-card.service';

export class ContextCardDto {
  @IsUUID()
  pageId: string;

  @IsString()
  @MaxLength(LINK_PREVIEW_URL_MAX_LENGTH)
  url: string;

  @IsString()
  @MaxLength(LINK_PREVIEW_TITLE_MAX_LENGTH)
  title: string;

  @Equals(true)
  confirmed: boolean;
}

@Controller('links')
export class ContextCardController {
  constructor(private readonly cards: ContextCardService) {}

  @Post('context-description')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @RequireSessionAuth()
  @SkipThrottle({
    ...ALL_NAMED_THROTTLERS_SKIPPED,
    [LINK_PREVIEW_THROTTLER]: false,
  })
  @Throttle({ [LINK_PREVIEW_THROTTLER]: { limit: 2, ttl: 60_000 } })
  suggest(@AuthUser() user: User, @Body() dto: ContextCardDto) {
    return this.cards.suggest(user, dto);
  }
}
