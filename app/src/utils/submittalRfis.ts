// RFIs raised from the submittal builder: matching a submittal line to its
// BoM product, finding the RFIs logged on a line, and the text they print as
// on the submittal PDF.

import { richToPlainText } from '../lib/richText';
import type { ProjectBoMItem, RFI, SubmittalItem } from '../types';

const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase();

/**
 * The BoM row for a submittal line, matched on manufacturer + model. Prefers
 * the row with the same owner-furnished flag (populate keeps OFE and non-OFE
 * copies as separate lines). Undefined when the line was added by hand and
 * isn't in the BoM — the RFI then uses a custom product.
 */
export function findBoMMatch(
  bomItems: ProjectBoMItem[],
  item: Pick<SubmittalItem, 'manufacturer' | 'model' | 'ownerFurnished'>,
): ProjectBoMItem | undefined {
  const hits = bomItems.filter(
    (b) => norm(b.manufacturer) === norm(item.manufacturer) && norm(b.model) === norm(item.model),
  );
  return hits.find((b) => !!b.ownerFurnished === !!item.ownerFurnished) ?? hits[0];
}

/** RFIs logged on a submittal line, in RFI-number order. */
export function rfisForItem(rfis: RFI[], itemId: string): RFI[] {
  return rfis
    .filter((r) => r.submittalItemId === itemId)
    .sort((a, b) => a.number.localeCompare(b.number));
}

/**
 * The lines a line item's RFIs print as on the submittal PDF, under the
 * item's note. Voided RFIs are left out.
 *   RFI-008 (Open): Select a color, black or white
 *   RFI-008 (Answered): Select a color, black or white  Response: Black
 */
export function rfiExportLines(rfis: RFI[]): string[] {
  return rfis
    .filter((r) => r.status !== 'Void')
    .map((r) => {
      const question = richToPlainText(r.description).replace(/\s+/g, ' ').trim() || r.subject;
      const response = r.responseSummary?.replace(/\s+/g, ' ').trim();
      return `${r.number} (${r.status}): ${question}${response ? `  Response: ${response}` : ''}`;
    });
}
