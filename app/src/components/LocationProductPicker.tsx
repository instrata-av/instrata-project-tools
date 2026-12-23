import { useMemo, useEffect } from 'react';
import { useStore } from '../store';

const CUSTOM = '__custom__';

interface LocationProductPickerProps {
  projectId: string;
  selectedLocation?: string;
  selectedProduct?: string;
  /** Product display text. With allowCustom, a defined label and no
   *  selectedProduct means "custom product" (a product not in the BoM). */
  productLabel?: string;
  /** Offer a "Custom product…" choice with a free-text name, for products
   *  that aren't in the project BoM (e.g. added to a submittal by hand). */
  allowCustom?: boolean;
  onLocationChange: (loc: string | undefined) => void;
  /** One call per change so callers update both fields together. label is
   *  "Manufacturer Model" for a BoM pick, the typed text for a custom
   *  product, and undefined for no product. */
  onProductChange: (productId: string | undefined, label?: string) => void;
}

export function LocationProductPicker({
  projectId,
  selectedLocation,
  selectedProduct,
  productLabel,
  allowCustom = false,
  onLocationChange,
  onProductChange,
}: LocationProductPickerProps) {
  const allBoM = useStore((s) => s.projectBoM);
  const bomItems = useMemo(() => allBoM.filter((b) => b.projectId === projectId), [allBoM, projectId]);

  const locations = useMemo(() => {
    const set = new Set<string>();
    for (const item of bomItems) {
      for (const loc of item.locations) {
        if (loc.room) set.add(loc.room);
      }
    }
    return Array.from(set).sort();
  }, [bomItems]);

  const filteredProducts = useMemo(() => {
    if (!selectedLocation) return bomItems;
    return bomItems.filter((item) =>
      item.locations.some((loc) => loc.room === selectedLocation),
    );
  }, [bomItems, selectedLocation]);

  const isCustom = allowCustom && !selectedProduct && productLabel !== undefined;

  // Reset product if it no longer appears in the filtered list. When the row
  // is gone from the BoM entirely (a DTools re-sync replaced it) and custom
  // products are allowed, keep the label so it carries on as a custom product.
  useEffect(() => {
    if (
      selectedProduct &&
      !filteredProducts.some((p) => p.id === selectedProduct)
    ) {
      const goneFromBoM = !bomItems.some((p) => p.id === selectedProduct);
      onProductChange(undefined, allowCustom && goneFromBoM ? productLabel ?? '' : undefined);
    }
  }, [selectedProduct, filteredProducts, bomItems, allowCustom, productLabel, onProductChange]);

  const handleSelect = (value: string) => {
    if (value === CUSTOM) {
      onProductChange(undefined, productLabel ?? '');
      return;
    }
    const item = bomItems.find((b) => b.id === value);
    onProductChange(item?.id, item ? `${item.manufacturer} ${item.model}`.trim() : undefined);
  };

  return (
    <div className="grid grid-cols-2 gap-4">
      <label>
        <span className="text-sm font-medium">Location</span>
        <select
          className="input mt-1.5"
          value={selectedLocation ?? ''}
          onChange={(e) =>
            onLocationChange(e.target.value || undefined)
          }
        >
          <option value="">&mdash; All Locations &mdash;</option>
          {locations.map((loc) => (
            <option key={loc} value={loc}>
              {loc}
            </option>
          ))}
        </select>
      </label>

      <label>
        <span className="text-sm font-medium">Product</span>
        <select
          className="input mt-1.5"
          value={isCustom ? CUSTOM : selectedProduct ?? ''}
          onChange={(e) => handleSelect(e.target.value)}
        >
          <option value="">&mdash; No Product &mdash;</option>
          {allowCustom && <option value={CUSTOM}>Custom product (not in the BoM)…</option>}
          {filteredProducts.map((item) => (
            <option key={item.id} value={item.id}>
              {item.manufacturer} {item.model}
            </option>
          ))}
        </select>
        {isCustom && (
          <input
            className="input mt-2"
            value={productLabel ?? ''}
            onChange={(e) => onProductChange(undefined, e.target.value)}
            placeholder="Manufacturer and model, e.g. JBL Control 26C/T"
            aria-label="Custom product"
          />
        )}
      </label>
    </div>
  );
}
