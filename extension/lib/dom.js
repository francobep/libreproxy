// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// The only place that creates DOM nodes. Nothing in here (or anywhere else in
// the extension) parses HTML from a string: text goes in as text nodes, and
// h() refuses any property that is not on a short allow-list.

/**
 * The element properties h() may assign. None of them can carry markup or
 * script, so a value that came from storage, a file or a web page can never
 * turn into code.
 */
const PROPERTIES = /** @type {const} */ ([
  'accept',
  'autocomplete',
  'checked',
  'disabled',
  'hidden',
  'id',
  'max',
  'maxLength',
  'min',
  'open',
  'placeholder',
  'rows',
  'spellcheck',
  'title',
  'type',
  'value',
]);

/** @type {ReadonlySet<string>} */
const ALLOWED = new Set(PROPERTIES);

/**
 * @typedef {typeof PROPERTIES[number]} PropertyName
 * @typedef {string | Node | null | undefined | false} Child
 * @typedef {Child | Children[]} Children
 */

/**
 * @template {HTMLElement} E
 * @template {Event} V
 * @typedef {(event: V & { currentTarget: E }) => void} Listener
 */

/**
 * @template {HTMLElement} E
 * @typedef {{
 *   class?: string,
 *   dataset?: Record<string, string>,
 *   style?: { background?: string },
 *   role?: string,
 *   onclick?: Listener<E, MouseEvent>,
 *   oninput?: Listener<E, Event>,
 *   onchange?: Listener<E, Event>,
 * } & { [A in `aria-${string}`]?: string }
 *   & { [P in Extract<keyof E, PropertyName>]?: E[P] }} Props
 */

/**
 * Tiny element builder.
 *
 * Children are appended before properties are set so that `value` works on a
 * <select>. Null, undefined and false children are skipped, which allows
 * `condition && h(...)`.
 *
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Props<HTMLElementTagNameMap[K]> | null} [props]
 * @param {...Children} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  el.append(...flatten(children));

  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined) continue;
    if (key === 'class') {
      el.className = String(value);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key === 'style') {
      Object.assign(el.style, value);
    } else if (key === 'onclick' || key === 'oninput' || key === 'onchange') {
      el.addEventListener(key.slice(2), /** @type {EventListener} */ (value));
    } else if (key === 'role' || key.startsWith('aria-')) {
      el.setAttribute(key, String(value));
    } else if (ALLOWED.has(key)) {
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (el))[key] = value;
    } else {
      throw new Error(`h(): property "${key}" is not allowed`);
    }
  }
  return el;
}

/**
 * Flattens nested lists of children and drops the skipped ones, leaving what
 * Element.append() and replaceChildren() accept.
 *
 * @param {Children[]} children
 * @returns {(string | Node)[]}
 */
export function flatten(children) {
  /** @type {(string | Node)[]} */
  const out = [];
  /** @param {Children} child */
  const visit = (child) => {
    if (Array.isArray(child)) child.forEach(visit);
    else if (child !== null && child !== undefined && child !== false) out.push(child);
  };
  visit(children);
  return out;
}

/**
 * Finds an element that the page's own HTML is known to contain.
 *
 * @template {Element} [T=HTMLElement]
 * @param {string} selector
 * @returns {T}
 */
export function $(selector) {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return /** @type {T} */ (el);
}

/**
 * Offers a JSON document as a download.
 *
 * @param {string} filename
 * @param {string} contents
 */
export function saveFile(filename, contents) {
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Reads a file the user picked, refusing anything larger than `maxBytes` so
 * that a huge or hostile file cannot exhaust memory.
 *
 * @param {File} file
 * @param {number} maxBytes
 * @returns {Promise<string>}
 */
export async function readTextFile(file, maxBytes) {
  if (file.size > maxBytes) {
    throw new Error(
      `That file is too large (the limit is ${Math.round(maxBytes / 1_000_000)} MB).`,
    );
  }
  return file.text();
}

/**
 * The message of anything that was thrown.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
