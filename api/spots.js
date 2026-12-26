'use strict';
// (v44) For one day this kept the spots that players added on the Gondwa TLC map (v43). Potservers has that map since December 25,
// 2026, with every item, so nothing is collected any more. This only answers pages from v43 that are still open somewhere, and can
// be deleted from the repository at any time.
module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.method === 'POST') { res.statusCode = 410; res.setHeader('Content-Type', 'application/json'); return res.end('{"error":"gone"}'); }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.setHeader('Allow', 'GET, POST'); return res.end(); }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.end("Every map's items come from Potservers now, so nothing is collected here.\n");
};
