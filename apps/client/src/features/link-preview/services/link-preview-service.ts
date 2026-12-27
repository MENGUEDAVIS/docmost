import api from "@/lib/api-client";
import { LinkPreview } from "@/features/link-preview/types/link-preview.types";

export async function getLinkPreview(data: {
  url: string;
  refresh?: boolean;
}): Promise<LinkPreview | null> {
  const req = await api.post<LinkPreview | null>("/links/preview", data);
  return req.data;
}

export async function suggestCardDescription(
  data: { pageId: string; url: string; title: string },
  signal: AbortSignal,
): Promise<string | null> {
  const res = await api.post<{ description: string } | null>(
    "/links/context-description",
    { ...data, confirmed: true },
    { signal, timeout: 25000 },
  );
  return res.data?.description ?? null;
}
