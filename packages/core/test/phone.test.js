'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normaliseIndianMobile, isValidIndianMobile, maskPhone } = require('../src/phone');

test('every common way of typing a number normalises to one form', () => {
  const forms = [
    '9876543210', '98765 43210', '98765-43210', '+919876543210',
    '+91 98765 43210', '919876543210', '09876543210', '00919876543210',
    ' +91-98765-43210 ', '(98765) 43210',
  ];
  for (const f of forms) {
    assert.strictEqual(normaliseIndianMobile(f), '+919876543210', `failed on "${f}"`);
  }
});

test('the same person cannot end up with two identities', () => {
  // This is what keeps the suppression list working.
  const a = normaliseIndianMobile('98765 43210');
  const b = normaliseIndianMobile('+91-9876543210');
  assert.strictEqual(a, b);
});

test('all valid Indian mobile prefixes are accepted', () => {
  for (const p of ['6', '7', '8', '9']) {
    assert.strictEqual(normaliseIndianMobile(`${p}123456789`), `+91${p}123456789`);
  }
});

test('landlines and invalid prefixes are rejected', () => {
  for (const bad of ['1234567890', '5876543210', '0123456789', '4012345678']) {
    assert.strictEqual(normaliseIndianMobile(bad), null, `should reject ${bad}`);
  }
});

test('wrong-length and junk input is rejected, never thrown', () => {
  for (const bad of ['', '   ', '987654321', '98765432101', 'abcdefghij',
                     null, undefined, {}, [], '+1 415 555 0123']) {
    assert.strictEqual(normaliseIndianMobile(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
});

test('a number given as a JS number still works', () => {
  assert.strictEqual(normaliseIndianMobile(9876543210), '+919876543210');
});

test('isValidIndianMobile only accepts the normalised form', () => {
  assert.strictEqual(isValidIndianMobile('+919876543210'), true);
  assert.strictEqual(isValidIndianMobile('9876543210'), false);
  assert.strictEqual(isValidIndianMobile('+91 98765 43210'), false);
  assert.strictEqual(isValidIndianMobile(null), false);
});

test('masking hides the middle so logs never carry a full number', () => {
  const masked = maskPhone('+919876543210');
  assert.strictEqual(masked, '+91 98xxx xx10');
  assert.ok(!masked.includes('9876543210'));
  assert.strictEqual(maskPhone('nonsense'), 'invalid');
});
