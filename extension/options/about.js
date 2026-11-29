// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// "About": what the extension does, what the browser keeps it from doing,
// what only its code keeps it from doing, where the data is, and where the
// source is. Every sentence here is a promise: docs/PERMISSIONS.md and
// docs/THREAT-MODEL.md say how each one is checked.

import { h, icon, link } from '../lib/dom.js';
import { LINKS } from '../lib/links.js';

/** @typedef {import('../lib/dom.js').Children} Children */

/**
 * One line of a list of things, after a mark.
 *
 * @param {string} mark  An icon's name.
 * @param {...Children} text
 */
function point(mark, ...text) {
  return h('li', null, icon(mark), h('span', null, ...text));
}

/**
 * What one entry of the list of the project's pages shows.
 *
 * @param {string} mark  An icon's name.
 * @param {string} title
 * @param {string} detail  What is there.
 * @returns {Children[]}
 */
function entry(mark, title, detail) {
  return [icon(mark), h('span', null, title, h('small', null, detail)), icon('external')];
}

/**
 * @param {HTMLElement} mark  The project's mark, as a picture.
 * @param {string} version
 * @returns {Children[]}
 */
export function aboutPage(mark, version) {
  return [
    h(
      'div',
      { class: 'about' },
      h(
        'div',
        { class: 'about-head' },
        mark,
        h(
          'div',
          null,
          h('h1', null, 'LibreProxy ', h('span', { class: 'tag', id: 'about-version' }, version)),
          h(
            'p',
            { class: 'lead' },
            'Switches the proxy of your browser: off, one proxy for every site, or a proxy ',
            'chosen site by site. It is free software with no account, no ads and no tracking, ',
            'made in the open by the LibreProxy authors: ',
            link(LINKS.authors, 'see who has contributed'),
            '.',
          ),
        ),
      ),
      h(
        'section',
        { class: 'card', id: 'about-does' },
        h('h2', null, 'What it does'),
        h(
          'ul',
          { class: 'can' },
          point('check', "Sets the browser's proxy settings to the mode you choose."),
          point('check', 'Keeps your proxies, rules and scripts on this device.'),
          point(
            'check',
            'Reads the address of the tab you are on when you click its toolbar button, to ',
            'show where that site goes.',
          ),
        ),
      ),
      h(
        'div',
        { class: 'pair' },
        h(
          'section',
          { class: 'card', id: 'about-cannot' },
          h('h2', null, 'What the browser does not let it do'),
          h(
            'ul',
            { class: 'cannot' },
            point('close', 'Run code in the pages you visit, or change them.'),
            point('close', 'Read your history, your bookmarks or your cookies.'),
            point('close', 'See the addresses of your other tabs.'),
            point('close', 'Fetch or load anything from the network.'),
          ),
          h(
            'p',
            { class: 'hint' },
            'Its permissions are proxy, storage and activeTab, with no access to any site, and ',
            'its content security policy allows no request.',
          ),
        ),
        h(
          'section',
          { class: 'card', id: 'about-never' },
          h('h2', null, 'What it could do and never does'),
          h(
            'ul',
            { class: 'cannot' },
            point('close', 'Send your traffic anywhere but where you chose.'),
            point('close', 'Take a picture of the tab you clicked it on.'),
            point('close', 'Store a proxy login. If a proxy asks for one, the browser asks you.'),
            point(
              'close',
              'Open a page or a connection by itself. The only way out is a link you click, ',
              "and every link leads to the project's own pages.",
            ),
          ),
          h(
            'p',
            { class: 'hint' },
            'Here nothing but the code stands in the way, so the project checks the code: its ',
            'audit and its tests fail if any of this changes.',
          ),
        ),
      ),
      h(
        'p',
        { class: 'hint' },
        link(LINKS.permissions, 'Every permission, explained'),
        ' · ',
        link(LINKS.threats, 'What it defends against, and where that stops'),
      ),
      h(
        'section',
        { class: 'card', id: 'about-data' },
        h('h2', null, 'Your data'),
        h(
          'ul',
          { class: 'can facts' },
          point(
            'server',
            'Your proxies, rules and scripts are kept on this device only, as plain text in ',
            "the browser's storage. They are not synced to an account.",
          ),
          point('lock', 'No proxy login is ever stored.'),
          point('eyeOff', 'Your settings never leave this device.'),
          point('export', 'A backup is a file you save yourself. It is not encrypted.'),
          point('globe', 'The proxies you choose can see your traffic: that is what a proxy is.'),
          point('trash', 'Removing the extension deletes all of it.'),
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', null, 'Open source'),
        h(
          'ul',
          { class: 'links' },
          h(
            'li',
            null,
            link(LINKS.source, entry('code', 'Source code', 'Every line, to read and to change')),
          ),
          h(
            'li',
            null,
            link(
              LINKS.verify,
              entry(
                'search',
                'Check this copy against the source',
                'How to compare what is installed with what is published',
              ),
            ),
          ),
          h(
            'li',
            null,
            link(
              LINKS.problems,
              entry('warning', 'Report a problem or suggest something', 'The list of issues'),
            ),
          ),
          h(
            'li',
            null,
            link(LINKS.changes, entry('list', 'What changed in each version', 'The changelog')),
          ),
          h(
            'li',
            null,
            link(LINKS.privacy, entry('eyeOff', 'Privacy policy', 'What is stored, read and sent')),
          ),
          h(
            'li',
            null,
            link(
              LINKS.security,
              entry(
                'lock',
                'Report a security problem privately',
                'How to reach the maintainers without publishing it',
              ),
            ),
          ),
          h(
            'li',
            null,
            link(LINKS.contributing, entry('plus', 'Take part', 'How to propose a change')),
          ),
          h(
            'li',
            null,
            link(
              LINKS.licence,
              entry('file', 'Licence', 'GNU General Public License, version 3 or later'),
            ),
          ),
        ),
      ),
      h(
        'p',
        { class: 'hint', id: 'licence-note' },
        'LibreProxy is free software under the GNU General Public License, version 3 or later: ',
        'you may use it, study it, share it and change it. It comes with no warranty.',
      ),
    ),
  ];
}
