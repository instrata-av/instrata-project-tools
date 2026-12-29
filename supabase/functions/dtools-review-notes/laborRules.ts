// Auto-Review labor check: the quoting rules, in one place.
//
// Source: D-Tools Quoting Process Guide rev 1/14/26 (§5) is true wherever it
// gives a number. Where it is silent, the AVSS bid-pipeline skill's extensions
// apply (decided 2026-12-29, Product Spec/auto-review-labor-spec.md §3).
// Product Spec/labor-estimating-rules.md and the skill's copy are kept in step
// with this file, not the other way round.
//
// Pure module: no Deno / Node APIs.

export const LABOR_CLASSES = [
  'display', 'display_mount', 'projector', 'projector_mount', 'projector_screen',
  'speaker_ceiling', 'speaker_pendant', 'speaker_surface',
  'microphone', 'ptz_camera', 'camera',
  'touch_panel', 'tablet_control', 'small_box', 'large_box', 'rack',
  'vc_bar', 'vc_room_kit', 'conferencing_bundle', 'tx_rx_kit',
  'als_transmitter', 'als_antenna', 'als_receiver',
  'accessory', 'cable', 'software', 'no_labor', 'unknown',
] as const;
export type LaborClass = typeof LABOR_CLASSES[number];

export const ROOM_SIGNALS = ['display', 'speaker', 'mic', 'camera', 'dsp', 'control', 'conferencing', 'rack'] as const;
export type RoomSignal = typeof ROOM_SIGNALS[number];

/** Install hours per unit (per speaker, not per pair): [min, max]. min = max when the guide gives one number. */
export interface InstallRate {
  min: number;
  max: number;
  /** 'guide' = Quoting Guide 1/14/26; 'skill' = bid-pipeline extension; 'none' = no install labor expected. */
  source: 'guide' | 'skill' | 'none';
  note?: string;
}

/** Install hours for a class. Displays and racks depend on size, so they take the class row's size / RU. */
export function installRate(cls: LaborClass, opts: { displaySizeIn?: number | null; rackRu?: number | null } = {}): InstallRate | null {
  switch (cls) {
    case 'display': {
      const s = opts.displaySizeIn ?? null;
      if (s === null) return null;                                   // size unknown: can't check
      if (s <= 43) return { min: 4, max: 4, source: 'guide' };
      if (s < 85) return { min: 6, max: 6, source: 'guide' };
      return { min: 8, max: 8, source: 'guide' };
    }
    case 'display_mount':    return { min: 2, max: 2, source: 'guide' };
    case 'projector':        return { min: 8, max: 8, source: 'guide', note: 'includes mount' };
    case 'projector_mount':  return { min: 0, max: 2, source: 'guide', note: 'checked with the projector: 8 hrs combined' };
    case 'projector_screen': return { min: 12, max: 24, source: 'guide', note: 'difficulty factor allowed upward' };
    case 'speaker_ceiling':  return { min: 1, max: 1, source: 'guide' };
    case 'speaker_pendant':  return { min: 2, max: 2, source: 'guide' };
    case 'speaker_surface':  return { min: 1, max: 2, source: 'skill', note: 'guide is silent; ceiling to pendant range' };
    case 'microphone':       return { min: 1, max: 2, source: 'skill', note: 'guide is silent' };
    case 'ptz_camera':       return { min: 1, max: 2.5, source: 'guide' };
    case 'camera':           return { min: 0.5, max: 1, source: 'skill', note: 'guide is silent (fixed / USB camera)' };
    case 'touch_panel':      return { min: 2, max: 2, source: 'guide' };
    case 'tablet_control':   return { min: 1, max: 1, source: 'skill', note: 'AVSS standard (decided 2026-12-29); guide is silent on tablets' };
    case 'small_box':        return { min: 1, max: 1, source: 'guide' };
    case 'large_box':        return { min: 2, max: 2, source: 'guide' };
    case 'rack': {
      const ru = opts.rackRu ?? null;
      if (ru === null) return { min: 4, max: 8, source: 'guide', note: 'RU unknown' };
      return ru < 24 ? { min: 4, max: 4, source: 'guide' } : { min: 8, max: 8, source: 'guide' };
    }
    case 'vc_bar':           return { min: 4, max: 4, source: 'guide' };
    case 'vc_room_kit':      return { min: 4, max: 8, source: 'skill', note: 'guide is silent; about codec 2 + camera 1-2.5 + touch panel 2' };
    case 'conferencing_bundle': return { min: 6, max: Infinity, source: 'guide', note: 'sum of the devices in the bundle, at least 6' };
    case 'tx_rx_kit':        return { min: 2, max: 2, source: 'guide', note: 'per kit (both ends)' };
    case 'als_transmitter':  return { min: 1, max: 1, source: 'guide' };
    case 'als_antenna':      return { min: 0.5, max: 1, source: 'guide' };
    case 'als_receiver':     return { min: 0.1, max: 0.25, source: 'guide' };
    case 'accessory':
    case 'cable':
    case 'software':
    case 'no_labor':         return { min: 0, max: 0, source: 'none' };
    case 'unknown':          return null;
  }
}

/** One line per class, for the classifier prompt and the app's class picker. */
export const CLASS_DESCRIPTIONS: Record<LaborClass, string> = {
  display: 'Flat-panel display, TV, monitor, interactive flat panel, or digital signage screen. Give display_size_in.',
  display_mount: 'Wall, ceiling, cart or stand mount for a flat-panel display (including mobile carts and video-wall mounts).',
  projector: 'Video projector (the projector itself, not its lens or mount).',
  projector_mount: 'Ceiling or wall mount, pole or adapter plate for a projector.',
  projector_screen: 'Projection screen of any kind (fixed, motorized, tab-tensioned).',
  speaker_ceiling: 'In-ceiling or tile-replacement loudspeaker.',
  speaker_pendant: 'Pendant (hanging) loudspeaker.',
  speaker_surface: 'Surface/wall-mount loudspeaker, soundbar without DSP, column array, or subwoofer.',
  microphone: 'Microphone a technician mounts: ceiling array, hanging/overhead, table/boundary, or gooseneck (including a wireless boundary or gooseneck base). NOT handheld, bodypack or lavalier transmitters or capsules (those are accessory), and NOT wireless receivers or access points (small_box).',
  ptz_camera: 'Pan-tilt-zoom conferencing or broadcast camera.',
  camera: 'Fixed or USB conferencing camera that is not part of an all-in-one bar.',
  touch_panel: 'Dedicated control touch panel, button panel/keypad, or room scheduling panel (Crestron, Extron, AMX, Q-SYS, Logitech Tap, etc.). Not a consumer tablet.',
  tablet_control: 'Consumer tablet (iPad, Android or Windows tablet) used as a control panel or room controller, with or without its case or dock.',
  small_box: 'Small rack or table device: extender, DA, small switcher, small amplifier, control processor, network switch (small), wireless presentation base unit, small DSP, media player, PC/mini-PC, mic receiver.',
  large_box: 'Large device: matrix switcher, large DSP/processor, large network switch, multi-channel amplifier of 2RU or more, codec appliance.',
  rack: 'Equipment rack or enclosure (floor, wall, or credenza rack). Give rack_ru.',
  vc_bar: 'All-in-one video conferencing bar (Logitech, Yealink, Poly, Neat, etc.): camera, mics and speakers in one unit, counted as one system including its own controller.',
  vc_room_kit: 'Video conferencing room kit sold as one part number with a separate codec or compute unit plus camera(s) and a touch controller (e.g. Cisco Room Kit EQ/Pro, Poly G7500 kits, Logitech/Yealink kits built on a separate compute box). Not an all-in-one bar.',
  conferencing_bundle: 'Packaged audio conferencing room bundle (Biamp, Shure, etc.) sold as one part number.',
  tx_rx_kit: 'Transmitter + receiver extender sold together as one kit.',
  als_transmitter: 'Assistive listening system transmitter.',
  als_antenna: 'Assistive listening system antenna or radiator.',
  als_receiver: 'Assistive listening receiver, lanyard, earpiece or headset handed to a listener.',
  accessory: 'Part with no install labor of its own: rack shelf, blank, lacing bar, power strip in a rack, adapter, battery, lens, bracket or mount part for something else, charging station, keyboard/mouse, case, handheld/bodypack/lavalier microphone transmitter or capsule, ceiling tile bridge.',
  cable: 'Cable, bulk wire, patch cord, connector or wall plate.',
  software: 'Software, license, subscription, warranty, or support plan.',
  no_labor: 'Anything else that is not installed by a technician (fees, shipping, labor placeholders).',
  unknown: 'Cannot tell what this is from the information given.',
};

/** Signal meanings, for the classifier prompt. */
export const SIGNAL_DESCRIPTIONS: Record<RoomSignal, string> = {
  display: 'a display or projector the room shows video on',
  speaker: 'a loudspeaker',
  mic: 'a microphone',
  camera: 'a conferencing camera (including the one in a VC bar)',
  dsp: 'an audio DSP the team programs (Biamp, QSC Core, Shure IntelliMix, etc.)',
  control: 'a third-party control processor or programmable control panel (Crestron, Extron, AMX, Q-SYS control)',
  conferencing: 'the room has video or audio conferencing (VC bar, codec, conferencing DSP, conferencing camera)',
  rack: 'an equipment rack',
};

/** Short names for notes and the app ("Display 55\"", "Small box"). */
export const CLASS_LABELS: Record<LaborClass, string> = {
  display: 'Display', display_mount: 'Display mount', projector: 'Projector', projector_mount: 'Projector mount',
  projector_screen: 'Projector screen', speaker_ceiling: 'Ceiling speaker', speaker_pendant: 'Pendant speaker',
  speaker_surface: 'Surface speaker', microphone: 'Microphone', ptz_camera: 'PTZ camera', camera: 'Camera',
  touch_panel: 'Touch panel', tablet_control: 'Control tablet', small_box: 'Small box', large_box: 'Large box',
  rack: 'Rack', vc_bar: 'VC bar', vc_room_kit: 'VC room kit', conferencing_bundle: 'Conferencing bundle',
  tx_rx_kit: 'Tx/Rx kit', als_transmitter: 'ALS transmitter', als_antenna: 'ALS antenna', als_receiver: 'ALS receiver',
  accessory: 'Accessory', cable: 'Cable', software: 'Software', no_labor: 'No labor', unknown: 'Unknown',
};

export function classLabel(cls: LaborClass, opts: { displaySizeIn?: number | null; rackRu?: number | null; unitsPerItem?: number } = {}): string {
  let s = CLASS_LABELS[cls];
  if (cls === 'display' && opts.displaySizeIn) s += ` ${opts.displaySizeIn}"`;
  if (cls === 'rack' && opts.rackRu) s += ` ${opts.rackRu}RU`;
  if ((opts.unitsPerItem ?? 1) === 2) s += ', sold in pairs';
  else if ((opts.unitsPerItem ?? 1) > 2) s += `, ${opts.unitsPerItem} per part`;
  return s;
}
