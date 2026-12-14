import { useEffect, useState } from 'react';
import { signRfiImageUrls } from './rfiAttachments';
import type { RFIAttachment } from '../types';

/** Signed URLs for an RFI's saved images, keyed by attachment id. */
export function useRfiImageUrls(attachments: RFIAttachment[] | undefined): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = (attachments ?? []).map((a) => a.filePath).join('|');

  useEffect(() => {
    let cancelled = false;
    const list = attachments ?? [];
    if (!list.length) return;
    signRfiImageUrls(list.map((a) => a.filePath)).then((byPath) => {
      if (cancelled) return;
      const byId: Record<string, string> = {};
      for (const a of list) if (byPath[a.filePath]) byId[a.id] = byPath[a.filePath];
      setUrls(byId);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return urls;
}
