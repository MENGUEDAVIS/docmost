import { Module } from '@nestjs/common';
import { ContextCardController } from './context-card.controller';
import { ContextCardService } from './context-card.service';
import { LinkPreviewController } from './link-preview.controller';
import { LinkPreviewService } from './link-preview.service';

@Module({
  controllers: [LinkPreviewController, ContextCardController],
  providers: [LinkPreviewService, ContextCardService],
})
export class LinkPreviewModule {}
