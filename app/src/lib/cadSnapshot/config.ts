// CAD snapshot reader configuration (spec v0.2 §5, §8.1): the block names,
// attribute names and schedule titles the snapshot looks for. A new tag block
// type or a renamed schedule is a change here, not in the reader.
//
// Taken from the Instrata block library as drawn on Rutgers Cooper Street
// (12186, 2026-12-16). Matching is case-insensitive.

export interface TagBlockDef {
  /** Real (dynamic-block-resolved) block name. */
  block: RegExp;
  /** Attribute holding the reference (TV3, SP1); the first one present wins. */
  refAttribs: string[];
  /** Attribute holding the instance ID "room.instance" (211.1). */
  idAttribs: string[];
  extraAttribs?: string[];
}

export interface CadConfig {
  tagBlocks: TagBlockDef[];
  premadeBlocks: { block: RegExp; typeAttrib: string }[];
  /** Legend samples and empty template values, never counted. */
  placeholders: RegExp;
  /** A Mounting cell that describes how, rather than naming a product. */
  mountDescription: RegExp;
  /** Tables by their title row. */
  schedules: {
    equipment: RegExp;
    premade: RegExp;
    rack: RegExp;
    index: RegExp;
    revisions: RegExp;
  };
}

export const CAD_CONFIG: CadConfig = {
  tagBlocks: [
    // Plan Equipment Reference, Plan Equipment Ref Wall-mount, … : ELEV_ID + SHEET ("TV3" / "211.1")
    // Plan Equipment Ref Ceiling Speaker: TYPE + ID ("SP1" / "100.1") + TAP_SETTING
    { block: /^plan equipment ref/i, refAttribs: ['ELEV_ID', 'TYPE'], idAttribs: ['SHEET', 'ID'], extraAttribs: ['TAP_SETTING'] },
  ],
  premadeBlocks: [{ block: /^cable_pre-?made$/i, typeAttrib: 'PRE-MADE_CABLE_TYPE' }],
  placeholders: /^(xxx\.y|id\d*|sp0|0+|a0+|wire 0000|cable id|)$/i,
  mountDescription: /mounted|suspended|included|\bbox\b|hardware|^n\/?a$|by others|installed by/i,
  schedules: {
    equipment: /^equipment schedule/i,
    premade: /pre-?made cable/i,
    rack: /^rack .*schedule/i,
    index: /drawing index|sheet index/i,
    revisions: /^revisions?$/i,
  },
};
