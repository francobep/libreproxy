// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Lint rules for the extension. Besides catching mistakes, this file encodes
// the project's security rules, so that CI rejects a change that breaks one.
// tools/audit.py checks the same rules a second, independent way.

import js from '@eslint/js';
import globals from 'globals';

// Globals that would open a network channel, run code from a string or keep
// data outside chrome.storage. This extension makes no network request at all.
const restrictedGlobals = [
  { name: 'fetch', message: 'LibreProxy makes no network requests.' },
  { name: 'XMLHttpRequest', message: 'LibreProxy makes no network requests.' },
  { name: 'WebSocket', message: 'LibreProxy makes no network requests.' },
  { name: 'EventSource', message: 'LibreProxy makes no network requests.' },
  { name: 'WebTransport', message: 'LibreProxy makes no network requests.' },
  { name: 'RTCPeerConnection', message: 'LibreProxy makes no network requests.' },
  { name: 'webkitRTCPeerConnection', message: 'LibreProxy makes no network requests.' },
  { name: 'RTCDataChannel', message: 'LibreProxy makes no network requests.' },
  { name: 'open', message: 'A page is left only through link() in lib/dom.js.' },
  { name: 'importScripts', message: 'Code is loaded only as local ES modules.' },
  { name: 'localStorage', message: 'Use chrome.storage.local.' },
  { name: 'sessionStorage', message: 'Use chrome.storage.session.' },
  { name: 'indexedDB', message: 'Use chrome.storage.local.' },
];

export default [
  { ignores: ['dist/', 'node_modules/'] },
  js.configs.recommended,
  {
    files: ['extension/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.serviceworker, chrome: 'readonly' },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // Mistakes.
      'array-callback-return': 'error',
      eqeqeq: ['error', 'always'],
      'no-constructor-return': 'error',
      'no-self-compare': 'error',
      'no-sequences': 'error',
      'no-template-curly-in-string': 'error',
      'no-throw-literal': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      radix: 'error',
      'no-console': ['error', { allow: ['error'] }],

      // No code from strings.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',

      // No surprises for the user or for the prototype chain.
      'no-alert': 'error',
      'no-extend-native': 'error',
      'no-new-wrappers': 'error',
      'no-proto': 'error',

      'no-restricted-globals': ['error', ...restrictedGlobals],
      'no-restricted-properties': [
        'error',
        { object: 'navigator', property: 'sendBeacon', message: 'No network requests.' },
        { object: 'document', property: 'write', message: 'No markup from strings.' },
        { object: 'document', property: 'writeln', message: 'No markup from strings.' },
        { object: 'document', property: 'cookie', message: 'Use chrome.storage.local.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[property.name=/^(innerHTML|outerHTML|srcdoc)$/]',
          message: 'No markup from strings: build nodes with h() from lib/dom.js.',
        },
        {
          selector:
            'CallExpression[callee.property.name=/^(insertAdjacentHTML|setHTMLUnsafe|createContextualFragment)$/]',
          message: 'No markup from strings: build nodes with h() from lib/dom.js.',
        },
        {
          selector:
            "MemberExpression[object.object.name='chrome'][object.property.name='storage'][property.name='sync']",
          message: 'Settings stay on this device.',
        },
        {
          selector: 'ImportExpression',
          message: 'Modules are imported statically, so the module graph is visible up front.',
        },
      ],
    },
  },
  {
    files: ['eslint.config.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: globals.node },
  },
];
