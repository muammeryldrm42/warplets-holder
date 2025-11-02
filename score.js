// /api/score.js  (Node runtime, Web Fetch handler)
import { Redis } from '@upstash/redis';               // :contentReference[oaicite:9]{index=9}
import { verifyMessage, JsonRpcProvider, Interface } from 'ethers'; // v6

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN
});

const CONTRACT_ADDRESS = '0x699727f9e01a822efdcf7333073f0461e5914b4e';
const BASE_RPC = 'https://developer-access-mainnet.base.org';
const provider = new JsonRpcProvider(BASE_RPC);

// tiny ABI for balanceOf
const erc721 = new Interface(['function balanceOf(address) view returns (uint256)']);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      // Top 50 scores
      const top = await redis.zrange('warplets:scores', 0, 49, { byScore: false, rev: true, withScores: true });
      // upstash returns flat array; normalize
      const out = [];
      for (let i = 0; i < top.length; i += 2) {
        const item = JSON.parse(top[i]);
        out.push({ ...item, score: Number(top[i+1]) });
      }
      return Response.json({ top: out });
    }

    if (request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return new Response(JSON.stringify({ error: 'Bad JSON' }), { status: 400 }); }
      const { fid, username='', address, score, ts, sig } = body || {};
      if (!fid || !address || !score || !ts || !sig) return new Response(JSON.stringify({ error: 'Missing fields' }), { status: 400 });

      // Basic anti-replay: +/- 5dk
      if (Math.abs(Date.now() - Number(ts)) > 5*60*1000) return new Response(JSON.stringify({ error: 'Stale timestamp' }), { status: 400 });

      const message = `warplets|fid:${fid}|score:${score}|ts:${ts}|addr:${address}`;
      let recovered;
      try { recovered = verifyMessage(message, sig); } catch { return new Response(JSON.stringify({ error: 'Bad signature' }), { status: 400 }); }
      if (recovered.toLowerCase() !== address.toLowerCase()) return new Response(JSON.stringify({ error: 'Signer mismatch' }), { status: 400 });

      // (Optional but recommended) Server-side holder check (cheap eth_call)
      try {
        const data = erc721.encodeFunctionData('balanceOf', [address]);
        const ret = await provider.call({ to: CONTRACT_ADDRESS, data });
        const bal = BigInt(ret);
        if (bal <= 0n) return new Response(JSON.stringify({ error: 'Not a holder' }), { status: 403 });
      } catch (e) {
        // On RPC issues, you may allow but log:
        console.warn('holder check error', e);
      }

      // Store in sorted set (score as ZADD score)
      const member = JSON.stringify({ fid, username, address, ts });
      await redis.zadd('warplets:scores', { score: Number(score), member });
      return Response.json({ ok: true });
    }

    return new Response('Method not allowed', { status: 405 });
  }
};
