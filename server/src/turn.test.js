import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudflareIceServers } from './turn.js';

test('returns an empty fallback when Cloudflare TURN is not configured', async () => {
  const result = await createCloudflareIceServers({
    keyId: '',
    keySecret: '',
    fetchImpl: async () => { throw new Error('must not fetch'); },
  });
  assert.deepEqual(result, { configured: false, iceServers: [] });
});

test('generates short-lived ICE server credentials without exposing the secret', async () => {
  let requestUrl = '';
  let requestOptions;
  const fakeFetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      ok: true,
      status: 201,
      json: async () => ({
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478'] },
          {
            urls: ['turn:turn.cloudflare.com:443?transport=tcp', 'turns:turn.cloudflare.com:443?transport=tcp'],
            username: 'temporary-user',
            credential: 'temporary-password',
          },
        ],
      }),
    };
  };

  const result = await createCloudflareIceServers({
    keyId: 'test-key-id',
    keySecret: 'server-only-secret',
    fetchImpl: fakeFetch,
  });

  assert.match(requestUrl, /generate-ice-servers$/);
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers.Authorization, 'Bearer server-only-secret');
  assert.equal(JSON.parse(requestOptions.body).ttl, 21600);
  assert.equal(result.configured, true);
  assert.equal(result.iceServers.length, 2);
  assert.equal(JSON.stringify(result).includes('server-only-secret'), false);
});

test('rejects a failed Cloudflare TURN credential request', async () => {
  await assert.rejects(
    createCloudflareIceServers({
      keyId: 'id',
      keySecret: 'secret',
      fetchImpl: async () => ({ ok: false, status: 401 }),
    }),
    /HTTP 401/,
  );
});

test('rejects an invalid ICE server response', async () => {
  await assert.rejects(
    createCloudflareIceServers({
      keyId: 'id',
      keySecret: 'secret',
      fetchImpl: async () => ({ ok: true, status: 201, json: async () => ({ iceServers: [] }) }),
    }),
    /invalid ICE server list/,
  );
});
