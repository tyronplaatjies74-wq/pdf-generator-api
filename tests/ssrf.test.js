import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateIp } from '../src/services/pdf.service.js';

test('blocks private and internal addresses, including IPv6 tricks', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.16.0.1',
    '::1', '::', 'fe80::1', 'fd00::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:a00:1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '0:0:0:0:0:ffff:7f00:1',
  ]) {
    assert.equal(isPrivateIp(ip), true, `${ip} should be blocked`);
  }
});

test('allows public addresses', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:808:808']) {
    assert.equal(isPrivateIp(ip), false, `${ip} should be allowed`);
  }
});
