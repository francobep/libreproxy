// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// The drawings behind icon() in dom.js. Each one is a list of strokes, written
// as SVG path data on a 16 x 16 grid and drawn as a 1.5 pixel line. They were
// drawn by hand for this project; nothing here is loaded from anywhere or
// built from input.

/** @type {Readonly<Record<string, readonly string[]>>} */
const DRAWINGS = {
  about: ['M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z', 'M8 7.5V11', 'M8 5.1v.1'],
  arrowRight: ['M3 8h10', 'M9 4l4 4-4 4'],
  check: ['M3.5 8.5l3 3 6-7'],
  chevronDown: ['M3.5 6L8 10.5 12.5 6'],
  chevronRight: ['M6 3.5L10.5 8 6 12.5'],
  close: ['M4 4l8 8', 'M12 4l-8 8'],
  code: ['M5.5 4.5L2 8l3.5 3.5', 'M10.5 4.5L14 8l-3.5 3.5'],
  copy: [
    'M6.5 6h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z',
    'M3 10.5V3.5a1 1 0 0 1 1-1h6.5',
  ],
  down: ['M8 3v9.5', 'M4 8.5l4 4 4-4'],
  export: ['M8 2.5v8', 'M4.5 7.5L8 11l3.5-3.5', 'M3 13.5h10'],
  external: [
    'M9.5 3H13v3.5',
    'M13 3L7.5 8.5',
    'M11 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h2.5',
  ],
  eye: [
    'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z',
    'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  ],
  eyeOff: [
    'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z',
    'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    'M2.5 2.5l11 11',
  ],
  file: ['M4 2h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M9 2v3h3'],
  globe: [
    'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z',
    'M2 8h12',
    'M8 2c1.7 1.6 2.5 3.6 2.5 6S9.7 12.4 8 14C6.3 12.4 5.5 10.4 5.5 8S6.3 3.6 8 2z',
  ],
  import: ['M8 11V3', 'M4.5 6L8 2.5 11.5 6', 'M3 13.5h10'],
  key: ['M5.5 13a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M7.3 8.7L13 3', 'M10.5 5.5L12 7'],
  list: ['M5.5 4h8', 'M5.5 8h8', 'M5.5 12h8', 'M2.5 4h.1', 'M2.5 8h.1', 'M2.5 12h.1'],
  lock: [
    'M4.5 7.5h7a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z',
    'M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2',
  ],
  plus: ['M8 3.5v9', 'M3.5 8h9'],
  reload: ['M13 8a5 5 0 1 1-1.6-3.7', 'M13 2.5V5.5H10'],
  search: ['M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10z', 'M10.6 10.6L14 14'],
  server: [
    'M3.5 3h9a.5.5 0 0 1 .5.5v3a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-3a.5.5 0 0 1 .5-.5z',
    'M3.5 9h9a.5.5 0 0 1 .5.5v3a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-3a.5.5 0 0 1 .5-.5z',
    'M5.5 5h.1',
    'M5.5 11h.1',
  ],
  settings: [
    'M2.5 5H7',
    'M11 5h2.5',
    'M2.5 11H5',
    'M9 11h4.5',
    'M9 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
    'M7 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  ],
  shield: ['M8 2l5 1.8V8c0 2.9-2 4.9-5 6-3-1.1-5-3.1-5-6V3.8z', 'M5.8 8l1.6 1.6 2.8-3.2'],
  trash: [
    'M3 4.5h10',
    'M6.5 4.5V3h3v1.5',
    'M4.5 4.5l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8',
    'M6.8 7v4',
    'M9.2 7v4',
  ],
  unlock: [
    'M4.5 7.5h7a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z',
    'M5.5 7.5V5.5a2.5 2.5 0 0 1 4.8-1',
  ],
  up: ['M8 13V3.5', 'M4 7.5l4-4 4 4'],
  warning: ['M8 2.5l6 10.5H2z', 'M8 6.5v3', 'M8 11.3v.1'],
};

export const ICONS = Object.freeze(DRAWINGS);
