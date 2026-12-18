import { useState } from 'react';
import { logoUrl, initialsFor } from '../lib/vendorContacts';

interface VendorLogoProps {
  domain: string;
  company: string;
  /** Box size in px. */
  size?: number;
  className?: string;
}

// Renders a company logo from its domain (Google favicon), falling back to a
// navy initials box when there's no domain or the image fails to load.
export function VendorLogo({ domain, company, size = 44, className = '' }: VendorLogoProps) {
  const src = logoUrl(domain);
  const [failed, setFailed] = useState(false);

  // Reset when the domain changes (e.g. switching between contacts) using the
  // recommended "adjust state during render" pattern instead of an effect.
  const [prevSrc, setPrevSrc] = useState(src);
  if (src !== prevSrc) {
    setPrevSrc(src);
    setFailed(false);
  }

  const dims = { width: size, height: size };
  const radius = Math.max(6, Math.round(size * 0.18));

  if (!src || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-navy text-white font-bold flex-shrink-0 ${className}`}
        style={{ ...dims, borderRadius: radius, fontSize: Math.round(size * 0.36) }}
      >
        {initialsFor(company)}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={company}
      className={`object-contain bg-surface-2 border border-border flex-shrink-0 ${className}`}
      style={{ ...dims, borderRadius: radius, padding: Math.max(3, Math.round(size * 0.09)) }}
      onError={() => setFailed(true)}
    />
  );
}
