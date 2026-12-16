const TURN_CREDENTIAL_TTL_SECONDS = 6 * 60 * 60;

export async function createCloudflareIceServers({
  keyId = process.env.CLOUDFLARE_TURN_KEY_ID,
  keySecret = process.env.CLOUDFLARE_TURN_KEY_SECRET,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!keyId || !keySecret) {
    return { configured: false, iceServers: [] };
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch API is unavailable in this Node.js runtime.');
  }

  const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${keySecret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SECONDS }),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Cloudflare TURN credential request failed with HTTP ${response.status}.`);
  }

  const payload = await response.json();
  if (!Array.isArray(payload?.iceServers) || payload.iceServers.length === 0) {
    throw new Error('Cloudflare TURN returned an invalid ICE server list.');
  }

  return { configured: true, iceServers: payload.iceServers };
}
