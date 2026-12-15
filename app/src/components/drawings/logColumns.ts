// Drawing log grid columns (spec §7.1). D-9: this layout is a draft to vet with
// the post-sales engineering manager. Reorder, relabel, resize or hide columns
// here. Every key below is already wired in LogGrid, so turning one on is a
// one-line change (set `visible: true`).
//
// `paste: true` columns, in this order, are the columns expected when rows are
// pasted from Excel into the grid (e.g. Ref | Description | Manufacturer |
// Model | Qty each | Notes).

export type LogColumnKey =
  | 'tag'              // reference tag (TV1); shown on every row of the group
  | 'itemDescription'  // what this product is (Flat Panel Display, 85")
  | 'role'             // display / mount / back box…
  | 'manufacturer'
  | 'model'
  | 'qty'              // quantity per instance of the reference
  | 'length'           // cables / adapters: 12', 2m
  | 'total'            // computed drawing quantity
  | 'placedIn'         // MR1 ×12, 1-1.601
  | 'sheets'           // AV115, AV402
  | 'catalog'          // current / discontinued / not in catalog
  | 'code'             // scrub code chip / picker
  | 'ofe'              // owner furnished flag
  | 'byOthers'         // by-others flag
  | 'notes'            // becomes the D-Tools line note in Phase 2
  | 'validated';       // engineer's validation tick

export interface LogColumn {
  key: LogColumnKey;
  label: string;
  /** CSS width (px). */
  width: number;
  visible: boolean;
  paste?: boolean;
  align?: 'left' | 'right' | 'center';
}

export const LOG_COLUMNS: LogColumn[] = [
  { key: 'tag',             label: 'Ref',          width: 70,  visible: true,  paste: true },
  { key: 'itemDescription', label: 'Description',  width: 210, visible: true,  paste: true },
  { key: 'role',            label: 'Role',         width: 100, visible: false },
  { key: 'manufacturer',    label: 'Manufacturer', width: 150, visible: true,  paste: true },
  { key: 'model',           label: 'Model',        width: 190, visible: true,  paste: true },
  { key: 'qty',             label: 'Qty each',     width: 70,  visible: true,  paste: true, align: 'right' },
  { key: 'length',          label: 'Length',       width: 70,  visible: false },
  { key: 'total',           label: 'Total',        width: 60,  visible: true,  align: 'right' },
  { key: 'placedIn',        label: 'Placed in',    width: 150, visible: true },
  { key: 'sheets',          label: 'Sheets',       width: 120, visible: true },
  { key: 'catalog',         label: 'Catalog',      width: 100, visible: true },
  { key: 'code',            label: 'Code',         width: 80,  visible: true,  align: 'center' },
  { key: 'ofe',             label: 'OFE',          width: 50,  visible: false, align: 'center' },
  { key: 'byOthers',        label: 'By others',    width: 70,  visible: false, align: 'center' },
  { key: 'notes',           label: 'Notes',        width: 220, visible: true,  paste: true },
  { key: 'validated',       label: 'Validated',    width: 80,  visible: true,  align: 'center' },
];

export const visibleColumns = () => LOG_COLUMNS.filter((c) => c.visible);
export const pasteColumns = () => LOG_COLUMNS.filter((c) => c.visible && c.paste).map((c) => c.key);
